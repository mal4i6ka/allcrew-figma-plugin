import type { RebindCounts } from './tokens/remap/rebind.ts'

type Locale = 'en' | 'ru'
type Storage = Pick<ClientStorageAPI, 'getAsync' | 'setAsync'>
const key = 'allcrewChannel.v1.uiLocale'

/** Shared by the panel and native-only entry points; automatic preferences are never persisted. */
export function createNoticeLocale() {
  let saved: Locale | null = null
  let preferred: Locale = 'en'
  let loading: Promise<void> | undefined
  return {
    get russian() { return (saved ?? preferred) === 'ru' },
    async read(storage: Storage, fallback?: Locale) {
      if (fallback === 'ru' || fallback === 'en') preferred = fallback
      loading ??= storage.getAsync(key).then((value: unknown) => {
        // An explicit selection made during startup wins over the earlier read.
        if (saved === null && (value === 'ru' || value === 'en')) saved = value
      }, () => {})
      await loading
      return saved
    },
    async select(storage: Storage, locale: Locale) {
      saved = locale
      await storage.setAsync(key, locale)
    },
  }
}

export const nativeLocale = createNoticeLocale()

export function quickProblem(problem: string): string {
  if (!nativeLocale.russian) return problem
  switch (problem) {
    case 'parameters must be JSON text': return 'Передайте параметры как текст в формате JSON'
    case 'parameters must be a JSON object, like {"name": "Card"}': return 'Параметры должны быть объектом JSON, например {"name": "Card"}'
    case '"type" is the command itself — leave it out of the parameters': return 'Поле "type" задаёт команду — уберите его из параметров'
    default: return problem.startsWith('not JSON: ') ? `Некорректный JSON: ${problem.slice(10)}` : problem
  }
}

export function russianRebind(c: RebindCounts): string {
  const skipped = c.skipped.alphaMismatch + c.skipped.noTarget + c.skipped.divergent
  return `переменных: ${c.aliases + c.literalsBound} · цветов стилей: ${c.styles} · привязок на холсте: ${c.nodes}` +
    (c.instanceOverrides ? ` (в экземплярах: ${c.instanceOverrides})` : '') +
    (c.thirdParty ? ` · из других библиотек: ${c.thirdParty}` : '') + (skipped ? ` · без изменений: ${skipped}` : '')
}

export function groupNotice(operation: string): string {
  switch (operation) {
    case 'group': return 'Группировка'
    case 'flatten': return 'Сведение в вектор'
    case 'union': return 'Объединение'
    case 'subtract': return 'Вычитание'
    case 'intersect': return 'Пересечение'
    case 'exclude': return 'Исключение'
    default: return operation
  }
}
