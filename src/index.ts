import { reactive, Plugin, computed, ComputedRef, watchEffect, ref } from 'vue'
import { OptionsInterface } from './interfaces/options'
import { PluginOptionsInterface } from './interfaces/plugin-options'
import { LanguageInterface } from './interfaces/language'
import { LanguageJsonFileInterface } from './interfaces/language-json-file'
import { ReplacementsInterface } from './interfaces/replacements'
import { choose } from './pluralization'
import { avoidExceptionOnPromise, avoidException } from './utils/avoid-exceptions'
import { hasPhpTranslations } from './utils/has-php-translations'

const isServer = typeof window === 'undefined'

/**
 * Stores the shared i18n class instance
 */
let sharedInstance: I18n = null

/**
 * The default options, for the I18n class
 */
const DEFAULT_OPTIONS: OptionsInterface = {
  lang: !isServer && document.documentElement.lang ? document.documentElement.lang.replace('-', '_') : null,
  fallbackLang: 'en',
  fallbackMissingTranslations: false,
  resolve: (lang: string) => new Promise((resolve) => resolve({ default: {} })),
  onLoad: (lang: string) => {}
}

/**
 * A computed property that reflects the current reactive language.
 *
 * This value is derived from the shared I18n instance. When the language
 * is updated via the I18n API, this computed value will automatically reflect
 * the new language.
 */
export const currentLocale: ComputedRef<string> = computed(() => {
  return I18n.getSharedInstance().getCurrentLanguage().value
})

/**
 * The default options, for the plugin.
 */
const DEFAULT_PLUGIN_OPTIONS: PluginOptionsInterface = {
  shared: true
}

/**
 * Checks if the language is loaded.
 */
export function isLoaded(lang?: string): boolean {
  return I18n.getSharedInstance().isLoaded(lang)
}

/**
 * Loads the language file.
 */
export function loadLanguageAsync(lang: string, dashLangTry = false): Promise<string | void> {
  return I18n.getSharedInstance().loadLanguageAsync(lang, dashLangTry)
}

/**
 * Get the translation for the given key.
 */
export function trans(key: string, replacements: ReplacementsInterface = {}): string {
  return I18n.getSharedInstance().trans(key, replacements)
}

/**
 * Get the translation for the given key and watch for any changes.
 */
export function wTrans(key: string, replacements: ReplacementsInterface = {}): ComputedRef<string> {
  return I18n.getSharedInstance().wTrans(key, replacements)
}

/**
 * Translates the given message based on a count.
 */
export function transChoice(key: string, number: number, replacements: ReplacementsInterface = {}): string {
  return I18n.getSharedInstance().transChoice(key, number, replacements)
}

/**
 * Translates the given message based on a count and watch for changes.
 */
export function wTransChoice(
  key: string,
  number: number,
  replacements: ReplacementsInterface = {}
): ComputedRef<string> {
  return I18n.getSharedInstance().wTransChoice(key, number, replacements)
}

/**
 * Returns the current active language.
 */
export function getActiveLanguage(): string {
  return I18n.getSharedInstance().getActiveLanguage()
}

/**
 * Resets all the data stored in memory.
 */
export const reset = (): void => {
  sharedInstance?.reset() // avoid creating a shared instance here
}

/**
 * Alias to `transChoice` to mimic the same function name from Laravel Framework.
 */
export const trans_choice = transChoice

/**
 * Type declarations for `$t` and `$tChoice` mixins.
 */
declare module 'vue' {
  interface ComponentCustomProperties {
    $t: typeof trans
    $tChoice: typeof transChoice
  }
}

/**
 * The Vue Plugin. to be used on your Vue app like this: `app.use(i18nVue)`
 */
export const i18nVue: Plugin<[options?: PluginOptionsInterface]> = {
  install(app, options: PluginOptionsInterface = {}) {
    options = { ...DEFAULT_PLUGIN_OPTIONS, ...options }

    const i18n = options.shared ? I18n.getSharedInstance(options, true) : new I18n(options)

    app.config.globalProperties.$t = (key: string, replacements: ReplacementsInterface) => i18n.trans(key, replacements)
    app.config.globalProperties.$tChoice = (key: string, number: number, replacements: ReplacementsInterface) =>
      i18n.transChoice(key, number, replacements)

    app.provide('i18n', i18n)
  }
}

/**
 * The I18n class. Encapsulates all language loading and translation logic.
 */
export class I18n {
  /**
   * Stores the loaded languages.
   */
  public static loaded: LanguageInterface[] = []

  // Stores options for the current instance
  private options: OptionsInterface

  // Stores a reactive reference to the current active language
  private currentLanguage = ref<string>(DEFAULT_OPTIONS.lang || DEFAULT_OPTIONS.fallbackLang)

  // Stores messages for the currently active language
  private activeMessages: object = reactive({})

  // Stores messages for fallback language
  private fallbackMessages: object = reactive({})

  // Stores the abort controller for the load promises.
  private abortController: AbortController

  /**
   * Creates a new instance of the I18n class, applying default options
   */
  constructor(options: OptionsInterface = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options }
    if (this.options.fallbackMissingTranslations) {
      this.loadFallbackLanguage()
    } else {
      this.load()
    }
  }

  /**
   * Sets options on the instance, preserving any values not present in new options
   */
  setOptions(options: OptionsInterface = {}, forceLoad: boolean = false): I18n {
    this.options = { ...this.options, ...options }

    if (forceLoad) {
      this.load()
    }

    return this
  }

  /**
   * Loads the language.
   */
  load(): void {
    this[isServer ? 'loadLanguage' : 'loadLanguageAsync'](this.getActiveLanguage())
  }

  /**
   * Load fallback language
   */
  loadFallbackLanguage(): void {
    if (!isServer) {
      this.resolveLangAsync(this.options.resolve, this.options.fallbackLang).then(({ default: messages }) => {
        this.applyFallbackLanguage(this.options.fallbackLang, messages)

        this.load()
      })

      return
    }

    const { default: messages } = this.resolveLang(this.options.resolve, this.options.fallbackLang)

    this.applyFallbackLanguage(this.options.fallbackLang, messages)
    this.loadLanguage(this.getActiveLanguage())
  }

  /**
   * Loads the language async.
   */
  loadLanguage(lang: string, dashLangTry: boolean = false): void {
    const loadedLang: LanguageInterface = I18n.loaded.find((row) => row.lang === lang)

    if (loadedLang) {
      this.setLanguage(loadedLang)

      return
    }

    const { default: messages } = this.resolveLang(this.options.resolve, lang)

    this.applyLanguage(lang, messages, dashLangTry, this.loadLanguage)
  }

  /**
   * Loads the language file.
   */
  loadLanguageAsync(lang: string, dashLangTry = false, ignoreAbort = false): Promise<string | void> {
    if (!ignoreAbort) {
      this.abortController?.abort()
      this.abortController = new AbortController()
    }

    const loadedLang: LanguageInterface = I18n.loaded.find((row) => row.lang === lang)

    if (loadedLang) {
      return Promise.resolve(this.setLanguage(loadedLang))
    }

    return new Promise((resolve, reject) => {
      this.abortController.signal.addEventListener('abort', () => {
        resolve()
      })

      this.resolveLangAsync(this.options.resolve, lang).then(({ default: messages }) => {
        resolve(this.applyLanguage(lang, messages, dashLangTry, this.loadLanguageAsync))
      })
    })
  }

  /**
   * Resolves the language file or data, from direct data, synchronously.
   */
  resolveLang(callable: Function, lang: string, data: { [key: string]: string } = {}): LanguageJsonFileInterface {
    if (!Object.keys(data).length) {
      data = avoidException(callable, lang)
    }

    if (hasPhpTranslations(isServer)) {
      return {
        default: {
          ...data,
          ...avoidException(callable, `php_${lang}`)
        }
      }
    }

    return { default: data }
  }

  /**
   * It resolves the language file or data, from direct data, require or Promise.
   */
  async resolveLangAsync(callable: Function, lang: string): Promise<LanguageJsonFileInterface> {
    let data = avoidException(callable, lang)

    if (!(data instanceof Promise)) {
      return this.resolveLang(callable, lang, data)
    }

    if (hasPhpTranslations(isServer)) {
      const [phpLang, jsonLang] = await Promise.all([
        avoidExceptionOnPromise(avoidException(callable, `php_${lang}`)),
        avoidExceptionOnPromise(data)
      ])

      return new Promise((resolve) =>
        resolve({
          default: {
            ...phpLang,
            ...jsonLang
          }
        })
      )
    }

    return new Promise(async (resolve) =>
      resolve({
        default: await avoidExceptionOnPromise(data)
      })
    )
  }

  /**
   * Applies the language data and saves it to the loaded storage.
   */
  applyLanguage(
    lang: string,
    messages: { [key: string]: string },
    dashLangTry: boolean = false,
    callable: Function
  ): string {
    if (Object.keys(messages).length < 1) {
      if (/[-_]/g.test(lang) && !dashLangTry) {
        return callable.call(
          this,
          lang.replace(/[-_]/g, (char) => (char === '-' ? '_' : '-')),
          true,
          true
        )
      }

      if (lang !== this.options.fallbackLang) {
        return callable.call(this, this.options.fallbackLang, false, true)
      }
    }

    const data: LanguageInterface = { lang, messages }
    this.addLoadedLang(data)

    return this.setLanguage(data)
  }

  applyFallbackLanguage(lang: string, messages: { [key: string]: string }): void {
    for (const [key, value] of Object.entries(messages)) {
      this.fallbackMessages[key] = value
    }

    this.addLoadedLang({
      lang: this.options.fallbackLang,
      messages
    })
  }

  /**
   * Adds to the array of loaded languages.
   */
  addLoadedLang(data: LanguageInterface): void {
    const foundIndex = I18n.loaded.findIndex((item) => item.lang === data.lang)

    if (foundIndex !== -1) {
      I18n.loaded[foundIndex] = data

      return
    }

    I18n.loaded.push(data)
  }

  /**
   * Sets the language messages to the activeMessages.
   */
  setLanguage({ lang, messages }: LanguageInterface): string {
    if (!isServer) {
      // When setting the HTML lang attribute, hyphen must be use instead of underscore.
      document.documentElement.setAttribute('lang', lang.replace('_', '-'))
    }

    this.options.lang = lang
    this.currentLanguage.value = lang

    for (const [key, value] of Object.entries(messages)) {
      this.activeMessages[key] = value
    }

    for (const [key, value] of Object.entries(this.fallbackMessages)) {
      if (!this.isValid(messages[key]) || this.activeMessages[key] === key) {
        this.activeMessages[key] = value
      }
    }

    for (const [key] of Object.entries(this.activeMessages)) {
      if (!this.isValid(messages[key]) && !this.isValid(this.fallbackMessages[key])) {
        this.activeMessages[key] = null
      }
    }

    this.options.onLoad(lang)
    return lang
  }

  /**
   * Returns the current active language.
   */
  getActiveLanguage(): string {
    return this.options.lang || this.options.fallbackLang
  }

  /**
   * Returns the reactive current active language
   */
  getCurrentLanguage(): ComputedRef<string> {
    return computed(() => this.currentLanguage.value)
  }

  /**
   * Checks if the language is loaded.
   */
  isLoaded(lang?: string): boolean {
    lang ??= this.getActiveLanguage()

    return I18n.loaded.some((row) => row.lang.replace(/[-_]/g, '-') === lang.replace(/[-_]/g, '-'))
  }

  /**
   * Get the translation for the given key.
   */
  trans(key: string, replacements: ReplacementsInterface = {}): string {
    return this.wTrans(key, replacements).value
  }

  /**
   * Get the translation for the given key and watch for any changes.
   */
  wTrans(key: string, replacements: ReplacementsInterface = {}): ComputedRef<string> {
    watchEffect(() => {
      let value = this.findTranslation(key)

      if (!this.isValid(value)) {
        value = this.findTranslation(key.replace(/\//g, '.'))
      }

      this.activeMessages[key] = this.isValid(value) ? value : key
    })

    return computed(() => this.makeReplacements(this.activeMessages[key], replacements))
  }

  /**
   * Translates the given message based on a count.
   */
  transChoice(key: string, number: number, replacements: ReplacementsInterface = {}): string {
    return this.wTransChoice(key, number, replacements).value
  }

  /**
   * Translates the given message based on a count and watch for changes.
   */
  wTransChoice(key: string, number: number, replacements: ReplacementsInterface = {}): ComputedRef<string> {
    const message = this.wTrans(key)

    replacements.count = number.toString()

    return computed(() => this.makeReplacements(choose(message.value, number, this.options.lang), replacements))
  }

  /**
   * Find translation in memory.
   */
  findTranslation(key) {
    if (this.isValid(this.activeMessages[key])) {
      return this.activeMessages[key]
    }

    const hasChildItems = this.activeMessages[`${key}.0`] !== undefined

    if (hasChildItems) {
      const childItems = Object.entries(this.activeMessages)
        .filter((item) => item[0].startsWith(`${key}.`))
        .map((item) => item[1])

      return reactive(childItems)
    }

    return this.activeMessages[key]
  }

  /**
   * Make the place-holder replacements on a line.
   */
  makeReplacements(message?: string, replacements?: ReplacementsInterface): string {
    const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

    const placeholders: Record<string, string> = {}
    for (const [key, value] of Object.entries(replacements || {})) {
      const text = value.toString()
      placeholders[`:${capitalize(key)}`] = capitalize(text)
      placeholders[`:${key.toUpperCase()}`] = text.toUpperCase()
      placeholders[`:${key}`] = text
    }

    const keys = Object.keys(placeholders)
    if (!keys.length) return message

    // Match the longest placeholder first and never scan inserted values again.
    const pattern = keys
      .sort((a, b) => b.length - a.length)
      .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|')

    return (message || '').replace(new RegExp(pattern, 'g'), (key) => placeholders[key])
  }

  /**
   * Checks if the message provided is valid.
   */
  isValid(message: string | null | undefined): boolean {
    return message !== undefined && message !== null
  }

  /**
   * Resets all the data stored in memory.
   */
  reset = (): void => {
    I18n.loaded = []
    this.options = DEFAULT_OPTIONS

    for (const [key] of Object.entries(this.activeMessages)) {
      this.activeMessages[key] = null
    }

    if (this === sharedInstance) {
      sharedInstance = null
    }
  }

  /**
   * Gets the shared I18n instance, instantiating it if not yet created
   */
  static getSharedInstance(options?: OptionsInterface, forceLoad: boolean = false): I18n {
    return sharedInstance?.setOptions(options, forceLoad) || (sharedInstance = new I18n(options))
  }
}
