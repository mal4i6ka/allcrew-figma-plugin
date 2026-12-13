/**
 * AllCrew Figma Workspace — unified plugin sandbox (main thread).
 *
 * Reads the file's LOCAL variables + collections + text styles via the Figma Plugin API
 * and builds either a design-token package or a Django project, depending on the
 * selected target (`options.target`).
 *
 * The core token engine is in src/tokens/engine.ts — a dependency-free port of the
 * original code.js pure functions. The Figma glue is guarded by `typeof figma`.
 */

import {
  readAliasTargets,
  settleUnreachedAliases,
  unreachedAliasNote,
  readAllVariables,
  readLibraryVariables,
  readLocalVariables,
  type CollectionEntry,
  type VariableEntry,
  type VariableSnapshot,
} from './variables'
import { emitMotionTokensJs } from './targets/django/tokens'
import { emitTokenArtifacts, previewThemeAxes, summarizeExport, tokenEmitOptionsFrom } from './tokens/index'
import { describeMapping, mappingFileProblems, mappingFromSettings, mappingToSettings, normalizeMapping, suggestMapping, type TokenMapping } from './tokens/mapping.ts'
import { emitBootstrapArtifacts } from './targets/django/bootstrap/map'
import { generateDesignKit } from './targets/django/generate/kit'
import type { BaseHtmlFrameworkLinks } from './targets/django/index'
import { serializeNode, type IrContainerNode, type IrNode } from './targets/django/ir'
import { emitDjango, emitDjangoProject, planRegeneration, type FreshFile } from './targets/django/index'
import { extractBreakpointTokens, generateBreakpointCollection, parseBreakpointName } from './targets/django/breakpoint-frames'
import { variableNamesForScope } from './targets/django/variable-names'
import { collectReactionDestinationIds } from './targets/django/interactions'
import { matchBootstrapComponent } from './targets/django/bootstrap/components'
import { imageFillUrls, scaleBorderRadius } from './targets/django/css-emitter'
import type { ThemableSetData, ThemableVariantData } from './targets/django/bootstrap/theme'
import { findAllByTypes, findAllWithCriteria, isTopLevelThroughSections, topLevelAncestorOrNull, walkSceneNodes } from './utils/tree'
import { asPanelCommand, checkpoint, setHostHidden, timeLeft } from './utils/budget'
import { applyFileDocsConfig, filePins, guidelinesSummary, readFileDocsConfig, readGuidelines, type SharedDataHost } from './docs/file-docs.ts'
import { exportPlate } from './canvas/plate'
import {
  ExportGuard,
  MAX_REPLY_RAW_BYTES,
  pixelRefusal,
  type ExportConstraint,
} from './agent/export-guard'
import { extractStrings, type ExtractedEntry } from './targets/django/i18n/extract'
import { translationKey } from './targets/django/i18n/normalize'
import { emitLocaleCatalogs, emitPo } from './targets/django/i18n/po'
import { resolveKey } from './targets/django/i18n/keys'
import { importTranslations, type ImportFormat } from './targets/django/i18n/index'
import { annotateVectorLeaves, annotateVideoFills, collectExportAssets, collectManualAssets, type AssetSourceNode } from './targets/django/export/assets'
import { videoFilename } from './targets/django/assets'
import { buildExportTree, buildRegenStaticFiles, type ExportFileContent } from './targets/django/export/file-tree'
import { emitDjangoScaffold } from './targets/django/project/index'
import {
  EXPORT_PRESETS,
  mergeExportOptions,
  normalizeExportOptions,
  normalizeUserPresets,
  normalizeUpdatePreferences,
  upsertUserPreset,
  parseLanguages,
  type ExportOptions,
  type ExportTokensOptions,
} from './settings'
import { MAPPING_SUPERSEDES, applyFileTokenConfig, pickFileTokenConfig, readFileTokenConfig, withMapping, writeFileTokenConfig, type FileTokenField } from './tokens/file-config.ts'
import {
  buildExportReport,
  buildFigmaFileReference,
  collectFlattenedPages,
  collectSpringReport,
  summarizeEmitterNotes,
} from './targets/django/export/report'
import { lintScopeAsync, type LintFinding } from './targets/django/lint/index'
import { annotateUnfixableFindings, applyLintFix, buildFixContext, type LintFixRequest, type LintFixResult } from './targets/django/lint/fix'
import { loadAnnotationForm, applyAnnotationForm, renderAnnotationPanel, type AnnotationFormState } from './targets/django/ui/annotation-panel'
import { readMotionData } from './targets/django/motion/beta-adapter'
import {
  EMPTY_MOTION_EXPORT_ARTIFACTS,
  emitMotionExportArtifacts,
  type MotionExportArtifacts,
  type MotionExportNode,
} from './targets/django/motion/export-assets'
import { planTypographyVariables, normalizeOptions as normalizeTokenOptions, varName, type TokenGraph, type TypographyPlan } from './tokens/engine'
import { buildDesignTokens } from './targets/design-tokens'
import { buildTauriExportTree } from './targets/tauri/index'
import { applyPaletteFix, generatePalette, suggestHarmoniousSpectrum, type PaletteSettings } from './tokens/palette'
import { normalizePaletteFix, normalizePaletteSettings } from './tokens/palette-settings'
import { foldSplitThemeCollections, singleModeCollectionState, type CollectionMerge } from './tokens/split-theme'
import { applyPalette, DEFAULT_APPLY_OPTIONS, type PaletteApplyOptions } from './targets/ds-tools/palette-apply'
import { readRemapInventory, type RemapInventory, type ScanDepth } from './targets/ds-tools/remap-inventory'
import {
  applyRemap,
  DEFAULT_REMAP_APPLY_OPTIONS,
  hasRemapSnapshot,
  readRenameMap,
  revertRemap,
  unparkLegacyNames,
  type RemapApplyOptions,
  type RemapScope,
} from './targets/ds-tools/remap-apply'
import { drawRemapBoard } from './targets/ds-tools/remap-board'
import { applyRebind, hasRebindSnapshot, previewRebind, revertRebind } from './targets/ds-tools/remap-rebind'
import { auditContrast, describeContrast } from './tokens/remap/audit'
import { parsePaletteInput } from './tokens/remap/input'
import { buildRemapPlan, type RemapOptions, type RemapPlan } from './tokens/remap/plan'
import { buildDirectColorReplacement } from './tokens/remap/direct'
import { buildMappingFile, parseMappingFile, planFromMappingFile, toCsv } from './tokens/remap/contract'
import { rewriteColors } from './tokens/remap/rewrite'
import { swatchesFromPalette } from './tokens/remap/sources'
import { listLibraryCollections, swatchesFromLibrary, swatchesFromSelection } from './targets/ds-tools/remap-sources'
import { parseColorLiteral, toHex } from './tokens/remap/color-literal'
import { deltaE } from './tokens/remap/match'
import { rgbToOklch } from './tokens/color'
import { buildDjangoDesignMd, buildTokenAudit, type DjangoDesignMdInput } from './targets/design-md/index'
import { buildComponentsMd, COMPONENTS_FILE, type ComponentDoc, type ComponentProperty } from './targets/design-md/component-docs'
import { buildTokenEntries } from './targets/design-md/model'
import { deliverPackage } from './delivery'
import { agentManifest, cancelAgentRequest, handleAgentRequest, setGates } from './agent/listener.ts'
import { storedGatesFor, withStoredGates, type StoredGates } from './agent/gate-storage.ts'
import { postToUi, setPanelUp } from './agent/ui-post.ts'
import { listenEverywhere, recordEvent } from './agent/events.ts'
import { startTextReview } from './agent/listen-ops.ts'
import { parseQuickParams, suggestCommands } from './agent/quick-action.ts'
import { setModuleProvider, setUiMessageRunner } from './agent/plugin-ops.ts'
import { setModuleAdminProvider } from './agent/module-ops.ts'
import { UI_COMMANDS } from './agent/ui-commands.ts'
import { rememberVariable, resolveVariableRef } from './agent/values.ts'
import {
  compareModuleVersions,
  describeModules,
  findModuleCommand,
  migrateModuleState,
  moduleCommandDefs,
  moduleStorageProblems,
  redactModuleState,
  registerModules,
  MODULE_COUNT_LIMIT,
  MODULE_SIZE_LIMIT,
  type RegisteredModule,
  type StoredModule,
} from './modules/registry.ts'
import { conditionMatches, moduleCapabilities, moduleStateValueError, parseUserModule, type ModuleProblem, type UserModule } from './modules/contract.ts'
import { MODULE_AUTHORING_GUIDE, MODULE_JSON_SCHEMA, MODULE_SCHEMA_ID, MODULE_TEMPLATE, moduleAgentPrompt } from './modules/schema.ts'
import { ANNOTATION_PROPERTIES, formatGridTrack, NETWORK_READ_LIMIT, planFont, planProps, readArc, readExports, readNetwork, repeatModifier, repeatWords } from './canvas/props.ts'
import { replaceCustomAnimationEntries, resolveFigmaAnimationStyle } from './canvas/motion-styles.ts'
import { describe3d } from './canvas/space3d.ts'
import { emitLibrary, emitReact, missingImports, type ReactOutput } from './targets/react/index.ts'
import { scaleCssUnits } from './targets/react/units.ts'
import { asCodeLayer, CODE_LAYER_EXECUTABLES } from './targets/react/code-layer.ts'
import { fileKeyFrom } from './targets/react/code-connect.ts'
import { componentName as reactComponentName } from './targets/react/jsx.ts'
import type { MotionSnapshot } from './targets/django/motion/types.ts'
import { exportVectorAsset } from './targets/django/assets.ts'
import {
  applyProps,
  describeAnimation,
  describeBrush,
  describeProfile,
  describeShaderPaints,
  describeEffects,
  describeGrids,
  describePaints,
  buildPaints,
  readGrids,
  readModes,
  variableName,
} from './canvas/apply.ts'
import { createNode, planCreate, syncSlideGrid, type CreatePlan, type CreateSpec } from './canvas/create.ts'
import { textRuns, writableFont } from './canvas/text-runs.ts'
import { compare, specFrom, type RoundTripFinding } from './canvas/roundtrip.ts'
import { sendableLinks } from './canvas/link-reader.ts'
import { docNames, placeDocs, type PlacedDocs } from './canvas/docs.ts'
import { addressIn, readOverrides } from './canvas/overrides.ts'
import { readKeyframes } from './canvas/keyframes.ts'
import { animatedShaderProperties, sameShaderInCatalogue } from './agent/paints.ts'
import { readPaintsForWrite } from './canvas/paint-reader.ts'
import { decorationWords } from './canvas/decoration.ts'
import { connectorWords, editorProblem, pageIdOf, tableWords, transitionWords } from './canvas/board.ts'
import { readEffects } from './canvas/effect-reader.ts'
import {
  bindingField,
  collectComponents,
  componentFor,
  describeProperties as describePropertyDefinitions,
  humanPropertyName,
  planComponentProperties,
  type PropertyType,
} from './canvas/components.ts'
import { binaryFile, slugify, textFile } from './agent/files.ts'
import { describeStyle, localStyles, styleFor, styleLinks, STYLE_KINDS, type StyleKind } from './canvas/styles.ts'
import { runModuleCommand } from './modules/run.ts'
import { beginRecording, endRecording } from './agent/ui-post.ts'
import { identity, mayDecide, type MailItem } from './mail/mailbox.ts'
import { ackMail, decideMail, mailMe, mailView, sendMail, watchMail } from './mail/store.ts'
import { nativeLocale, quickProblem, russianRebind, groupNotice } from './native-notices.ts'

/* ------------------------------------------------------------------ types */

export type ExportScope = { mode: 'page' } | { mode: 'selection' } | { mode: 'frame'; frameId: string }

export interface ExportModules {
  tokens: boolean
  templates: boolean
  i18n: boolean
  animation: boolean
}

type PluginMessage =
  | { type: 'get-ui-locale'; preferred?: 'ru' | 'en' }
  | { type: 'set-ui-locale'; locale: 'ru' | 'en' }
  | { type: 'READ_VARIABLES' }
  | { type: 'EMIT_TOKENS' }
  | { type: 'EMIT_DJANGO'; cssFile: string; scope?: ExportScope }
  | { type: 'EMIT_DJANGO_PROJECT'; cssFile: string; scope?: ExportScope; existingFiles?: Record<string, string | Uint8Array> }
  | { type: 'SCAN'; scope: ExportScope; lintMaxDepth?: number }
  | { type: 'SCAN_TOP' }
  | { type: 'SCROLL_INTO_VIEW'; nodeId: string }
  | { type: 'FIX_LINT'; findings: LintFixRequest[] }
  | { type: 'LOAD_ANNOTATION_PANEL'; nodeId: string }
  | { type: 'SET_ANNOTATION'; nodeId: string; form: AnnotationFormState }
  | { type: 'IMPORT_TRANSLATIONS'; content: string; format: ImportFormat; scope: ExportScope }
  | { type: 'CONFIRM_EXPORT'; scope: ExportScope; modules: ExportModules; cssFile: string; existingFiles?: Record<string, string> }
  | { type: 'SAVE_EXPORT_OPTIONS'; options: Partial<ExportOptions> }
  | { type: 'SAVE_UPDATE_PREFERENCES'; preferences: unknown }
  | { type: 'OPEN_EXTERNAL'; url: string }
  | { type: 'UI_RESIZE'; width: number; height: number; persist?: boolean }
  | { type: 'HOST_VISIBILITY'; hidden: boolean }
  | { type: 'LIST_VARIABLE_COLLECTIONS' }
  | { type: 'THEME_AXES_PREVIEW'; tokens?: Partial<ExportTokensOptions>; detect?: boolean }
  | { type: 'TOKENS_MAPPING'; collection?: string; mapping?: unknown; suggest?: boolean; file?: string; request?: number }
  | { type: 'TOKENS_MAPPING_SET'; mapping: unknown; collection?: string; file?: string; request?: number }
  | { type: 'SYNC_BREAKPOINT_FRAMES' }
  | { type: 'SAVE_USER_PRESET'; label: string; values: unknown }
  | { type: 'DELETE_USER_PRESET'; id: string }
  | { type: 'GENERATE_BREAKPOINT_COLLECTION'; breakpoints?: Record<string, number> }
  | { type: 'GENERATE_KIT' }
  // The generic canvas primitives — see src/canvas/
  | { type: 'NODE_CREATE'; nodes: unknown; parent?: string; dryRun?: boolean }
  | { type: 'NODE_SET'; nodes: unknown; dryRun?: boolean }
  | {
      type: 'NODE_QUERY'
      name?: string
      types?: string[]
      nodeId?: string
      within?: string
      pageId?: string
      data?: Record<string, string>
      limit?: number
      props?: boolean
    }
  | {
      type: 'COMPONENT_CATALOG'
      query?: string
      source?: 'local' | 'library' | 'all'
      scope?: 'page' | 'document'
      usage?: boolean
      limit?: number
    }
  | { type: 'NODE_CLONE'; nodes: unknown; dryRun?: boolean }
  | { type: 'NODE_GROUP'; nodes: unknown; as?: string; props?: unknown; repeat?: unknown }
  | {
      type: 'COMPONENT_MAKE'
      nodes: unknown
      as?: string
      name?: string
      description?: string
      links?: unknown
      props?: unknown
    }
  | {
      type: 'COMPONENT_PROPERTY'
      component: string
      add?: unknown
      edit?: unknown
      remove?: unknown
      bind?: unknown
    }
  | {
      type: 'NODE_EXPORT'
      nodes: unknown
      format?: string
      scale?: number
      width?: number
      height?: number
      outlineText?: boolean
      fps?: number
      quality?: string
      loop?: number
      withoutChildren?: boolean
      contentsOnly?: boolean
      useAbsoluteBounds?: boolean
      colorProfile?: string
      svgIdAttribute?: boolean
      svgSimplifyStroke?: boolean
      offset?: number
      maxPixels?: number
      budgetBytes?: number
      byteOffset?: number
    }
  | { type: 'FONT_FAMILY_AXES'; family: string }
  | { type: 'MOTION_STYLES' }
  | {
      type: 'MOTION_STYLE_SET'
      id?: string
      name: string
      description?: string
      entries: Array<{ style: string; props?: Record<string, unknown> }>
    }
  | { type: 'MOTION_STYLE_MOVE'; id?: string; folder?: string; after?: string | null }
  | { type: 'SHADER_LIST'; kind?: string; scope?: string }
  | { type: 'STYLE_LIST'; kind?: string; query?: string; limit?: number }
  | {
      type: 'STYLE_MAKE'
      as: string
      name: string
      description?: string
      from?: string
      paints?: unknown
      effects?: unknown
      text?: unknown
      grid?: unknown
    }
  | { type: 'STYLE_REMOVE'; kind: string; name: string }
  | { type: 'STYLE_MOVE'; kind: string; name?: string; after?: string | null; folder?: string; afterFolder?: string | null }
  | { type: 'PAGE_LIST' }
  | { type: 'FLOW_LIST'; pageId?: string }
  | { type: 'FLOW_SET'; flows: unknown; pageId?: string }
  | { type: 'PAGE_CREATE'; name: string; activate?: boolean; divider?: boolean }
  | { type: 'SELECTION_COLORS' }
  | { type: 'FILE_THUMBNAIL' }
  | { type: 'FILE_THUMBNAIL_SET'; nodeId: string | null }
  | { type: 'UNDO' }
  | { type: 'PAGE_SET'; pageId?: string; name?: string; background?: unknown; prototypeBackground?: unknown; guides?: unknown }
  | { type: 'VIEWPORT' }
  | { type: 'VIEWPORT_SET'; nodes?: unknown; center?: unknown; zoom?: number }
  | { type: 'STORAGE_KEYS' }
  | { type: 'STORAGE_REMOVE'; keys: unknown }
  | { type: 'UI_POSITION'; x?: number; y?: number }
  | { type: 'CHANGES_WATCH'; on: boolean; document?: boolean }
  | { type: 'CHANGES_READ'; since?: number; limit?: number; origin?: string }
  | { type: 'SELECTION_SET'; nodes?: unknown; text?: unknown }
  | { type: 'VARIABLE_SUGGEST'; nodes?: unknown }
  // Dev Mode: the links, notes and measurements a designer leaves for the person writing the code
  | { type: 'DEV_LINK_LIST'; nodes?: unknown; includeChildren?: boolean }
  | { type: 'DEV_LINK_SET'; nodes?: unknown; add?: unknown; edit?: unknown; remove?: unknown }
  | { type: 'ANNOTATE'; nodes?: unknown; label?: string; properties?: unknown; category?: string; clear?: boolean }
  | { type: 'ANNOTATION_CATEGORIES' }
  | { type: 'ANNOTATION_CATEGORY_SET'; add?: unknown; edit?: unknown; remove?: unknown }
  | { type: 'MEASURE_LIST'; nodes?: unknown }
  | { type: 'MEASURE_SET'; add?: unknown; edit?: unknown; remove?: unknown }
  | { type: 'NODE_ROUNDTRIP'; nodes: unknown; depth?: number; keep?: boolean; ignore?: unknown }
  | { type: 'TRANSFER_STATUS' }
  | { type: 'NODE_SPEC'; nodes: unknown; depth?: number; budgetBytes?: number; localComponents?: string }
  | { type: 'NODE_BUILD'; nodes: unknown; images?: unknown; parent?: string; ignore?: unknown; dryRun?: boolean }
  | {
      type: 'EMIT_REACT'
      scope?: ExportScope
      name?: string
      pageId?: string
      pages?: unknown
      components?: unknown
      libraryComponents?: boolean
      limit?: number
      fileUrl?: string
      codeLayer?: boolean
    }
  // User modules (see TASK-user-modules.md)
  | { type: 'MODULES_LIST' }
  | { type: 'MODULE_SCHEMA' }
  | { type: 'MODULE_INSPECT'; file: unknown }
  | { type: 'MODULE_INSTALL'; file: unknown; replace?: boolean; allowDowngrade?: boolean }
  | { type: 'MODULE_REMOVE'; id: string }
  | { type: 'MODULE_ENABLE'; id: string; enabled: boolean }
  | { type: 'MODULE_EXPORT'; id: string }
  | { type: 'MODULE_VIEW'; id: string; screen?: 'main' | 'settings' }
  | { type: 'MODULE_STATE_SET'; id: string; field: string; value: unknown }
  | { type: 'MODULE_RUN'; id: string; screen: 'main' | 'settings'; block: number; confirm?: boolean }
  // Design-tokens target messages
  | {
      type: 'SCAN_TOKENS'
      docs?: { componentDocs?: boolean; componentPreviews?: boolean; previewBudgetMb?: number }
      tokens?: { includeLibraries?: boolean; emitNative?: boolean }
    }
  | { type: 'GENERATE_TYPOGRAPHY' }
  | { type: 'DELIVER'; files: Record<string, string | { base64: string }>; dryRun?: boolean }
  | { type: 'DOCS_TO_CANVAS'; files?: Record<string, string | Uint8Array | { base64: string }> }
  // File mail
  | { type: 'MAIL_REFRESH' }
  | { type: 'MAIL_SEND'; to: string[]; text: string; kind?: string; thread?: string; ttlHours?: number; attachSelection?: boolean }
  | { type: 'MAIL_ACK'; ids: string[] }
  | { type: 'MAIL_DECIDE'; id: string; decision: 'approved' | 'declined'; note?: string }
  | { type: 'MAIL_FOCUS'; nodeId: string }
  // DS Tools target messages
  | { type: 'PREVIEW_PALETTE'; settings: unknown }
  | { type: 'SUGGEST_SPECTRUM'; settings: unknown }
  | { type: 'FIX_PALETTE'; settings: unknown; fix: unknown }
  | { type: 'APPLY_PALETTE'; settings: unknown; applyOptions?: Partial<PaletteApplyOptions> }
  | { type: 'SAVE_PALETTE_SETTINGS'; settings: unknown }
  | { type: 'REMAP_SOURCE_PREVIEW'; source: RemapSource }
  | { type: 'REMAP_DIRECT_PREVIEW'; from: string; to: string; depth?: ScanDepth }
  | {
      type: 'REMAP_DIRECT_APPLY'
      from: string
      to: string
      depth?: ScanDepth
      applyOptions?: Partial<RemapApplyOptions>
    }
  | { type: 'REMAP_SCAN'; depth?: ScanDepth }
  | { type: 'REMAP_LIST_LIBRARIES' }
  | { type: 'REMAP_PREVIEW'; source: RemapSource; options?: Partial<RemapOptions>; overrides?: Record<string, string>; excluded?: string[] }
  | {
      type: 'REMAP_APPLY'
      source: RemapSource
      options?: Partial<RemapOptions>
      applyOptions?: Partial<RemapApplyOptions>
      overrides?: Record<string, string>
      excluded?: string[]
    }
  | { type: 'REMAP_REVERT' }
  | {
      type: 'REMAP_BOARD'
      /** Where the new palette comes from, when the plugin is to work the mapping out itself. */
      source?: RemapSource
      /** A `mapping.json` document instead: the board draws the correspondence it carries,
       * whoever computed it. Exactly one of `source` and `mapping` belongs in a call. */
      mapping?: unknown
      /** Names the section and identifies it, so boards of different kinds coexist. */
      title?: string
      options?: Partial<RemapOptions>
      overrides?: Record<string, string>
      excluded?: string[]
    }
  | { type: 'REMAP_UNPARK' }
  | { type: 'REMAP_REBIND_PREVIEW'; source: RemapSource; options?: Partial<RemapOptions>; overrides?: Record<string, string>; excluded?: string[]; scope?: RemapScope }
  | { type: 'REMAP_REBIND_APPLY'; source: RemapSource; options?: Partial<RemapOptions>; overrides?: Record<string, string>; excluded?: string[]; scope?: RemapScope }
  | { type: 'REMAP_REBIND_REVERT' }
  | { type: 'REMAP_EXPORT_MAPPING'; source: RemapSource; options?: Partial<RemapOptions>; format: 'json' | 'csv'; overrides?: Record<string, string>; excluded?: string[] }
  | {
      type: 'REMAP_REWRITE_FILES'
      source: RemapSource
      options?: Partial<RemapOptions>
      overrides?: Record<string, string>
      excluded?: string[]
      files: Array<{ name: string; text: string }>
      snap?: number
      byName?: boolean
      mode?: string | null
    }
  // Agent listener messages (see src/agent/, agent/README.md)
  | { type: 'AGENT_SET_GATES'; read: boolean; write: boolean }
  | { type: 'AGENT_REQUEST'; id: string; op: string; params?: unknown; budgetMs?: unknown }
  | { type: 'AGENT_CANCEL'; ids?: unknown; reason?: unknown }

/* ------------------------------------------------------------------ remap */

/**
 * The document reading is kept between messages: the walk is the expensive part, and the
 * table re-plans on every edit. Any write invalidates it.
 */
let remapInventory: RemapInventory | null = null
/** How deep the last reading went, so an implicit rescan does not silently widen it. */
let remapDepth: ScanDepth = 'document'
/** When that reading was taken — see `inventoryStamp`. */
let remapInventoryAt = 0

/**
 * Which reading a plan was built on, reported with every plan-shaped answer.
 *
 * The inventory outlives the scan that produced it: it is reused by every preview until a write
 * invalidates it, and a preview with no inventory quietly takes one. That is fine for a person
 * who just pressed Scan themselves and can see the file, and a trap for an agent — a plan can
 * be perfectly self-consistent about a document that has since moved on, and nothing in the
 * answer said so. Only explicit writes clear it; a designer dragging layers does not.
 *
 * So the answer carries its own provenance and the caller decides whether to trust it. Cheap to
 * produce, and it turns an invisible assumption into a checkable fact.
 */
function inventoryStamp(): { scannedAt: string; ageMs: number; depth: ScanDepth; sites: number } | null {
  if (!remapInventory) return null
  return {
    scannedAt: new Date(remapInventoryAt).toISOString(),
    ageMs: Date.now() - remapInventoryAt,
    depth: remapDepth,
    sites: remapInventory.sites.length,
  }
}

/** The one place the inventory is read, so its stamp can never disagree with it. */
async function readInventory(depth: ScanDepth): Promise<RemapInventory> {
  const inventory = await readRemapInventory((label) => postToUi({ type: 'REMAP_PROGRESS', label }), depth)
  remapInventory = inventory
  remapDepth = depth
  remapInventoryAt = Date.now()
  return inventory
}

/** A row the human overrode in the approval table: site id → forced `#RRGGBB`. */
function applyRemapOverrides(plan: RemapPlan, overrides: Record<string, string> | undefined): RemapPlan {
  if (!overrides) return plan
  for (const entry of plan.entries) {
    const forced = overrides[entry.site.id]
    if (!forced) continue
    const literal = parseColorLiteral(forced)
    if (!literal) continue
    entry.to = { r: literal.rgba.r, g: literal.rgba.g, b: literal.rgba.b, a: entry.from.a }
    entry.deltaE = deltaE(entry.from, entry.to)
    entry.toName = null
    entry.via = 'nearest'
    entry.flags = entry.flags.filter((flag) => flag !== 'unchanged')
    if (!entry.flags.includes('manual')) entry.flags.push('manual')
  }
  return plan
}

/**
 * Where the new palette comes from. A paste always works and is the fallback; the others know
 * more — the generator knows its own families and steps exactly, a library knows the names a
 * team already agreed on — and that structure is worth more than anything inferred from bare
 * hexes.
 */
export type RemapSource =
  | { kind: 'paste'; text: string }
  | { kind: 'generator'; settings: unknown }
  | { kind: 'selection' }
  | { kind: 'library'; key: string; mode?: string | null }

type ResolvedPalette = { swatches: ReturnType<typeof parsePaletteInput>['swatches']; warnings: string[] }

/**
 * The last palette read, kept against the source that produced it.
 *
 * The table rebuilds on every edit — an override, a toggle — and each rebuild used to re-read
 * the source from scratch. For a library that is a hundred-odd round-trips per keystroke,
 * which is most of the time a preview takes. Everything but a canvas selection is a pure
 * function of the descriptor, so the same descriptor gives the same answer — and a selection,
 * which is not, is never cached.
 */
let remapPalette: { key: string; palette: ResolvedPalette } | null = null

async function resolveRemapSource(source: RemapSource): Promise<ResolvedPalette> {
  // A selection is the one source whose input is not in its descriptor: `{kind:'selection'}`
  // says nothing about what is selected, so the same key would hand back a palette read from a
  // different set of layers.
  if (source.kind === 'selection') return readRemapSource(source)

  const key = JSON.stringify(source)
  if (remapPalette && remapPalette.key === key) return remapPalette.palette
  const palette = await readRemapSource(source)
  remapPalette = { key, palette }
  return palette
}

async function readRemapSource(source: RemapSource): Promise<ResolvedPalette> {
  switch (source.kind) {
    case 'generator': {
      const settings = normalizePaletteSettings(source.settings)
      return { swatches: swatchesFromPalette(generatePalette(settings)), warnings: [] }
    }
    case 'selection': {
      postToUi({ type: 'REMAP_PROGRESS', label: 'reading the selection…' })
      const result = await swatchesFromSelection()
      return { swatches: result.swatches, warnings: result.warnings }
    }
    case 'library': {
      const result = await swatchesFromLibrary(source.key, source.mode ?? null, (label) =>
        postToUi({ type: 'REMAP_PROGRESS', label })
      )
      return { swatches: result.swatches, warnings: result.warnings }
    }
    default: {
      const parsed = parsePaletteInput(source.text)
      return { swatches: parsed.swatches, warnings: parsed.warnings }
    }
  }
}

async function planRemap(
  source: RemapSource,
  options: Partial<RemapOptions> | undefined,
  overrides: Record<string, string> | undefined,
  excluded?: readonly string[]
): Promise<{ plan: RemapPlan; palette: ReturnType<typeof parsePaletteInput>['swatches'] }> {
  const inventory = remapInventory ?? (await readInventory(remapDepth))
  const resolved = await resolveRemapSource(source)
  postToUi({ type: 'REMAP_PROGRESS', label: `matching ${resolved.swatches.length} new colors…` })
  const plan = buildRemapPlan({
    sites: inventory.sites,
    palette: resolved.swatches,
    primaryModeId: inventory.primaryModeId,
    // The plan only needs the pair; the text/boundary distinction belongs to the audit.
    adjacency: inventory.adjacency.map((pair) => [pair.a, pair.b] as [string, string]),
    excluded,
    options,
  })
  plan.warnings.push(...resolved.warnings)
  return { plan: applyRemapOverrides(plan, overrides), palette: resolved.swatches }
}

async function planDirectRemap(from: string, to: string, depth: ScanDepth): Promise<RemapPlan> {
  const fromLiteral = parseColorLiteral(from)
  if (!fromLiteral) throw new Error('Enter the source color as #RRGGBB.')
  const toLiteral = parseColorLiteral(to)
  if (!toLiteral) throw new Error('Enter the replacement color as #RRGGBB.')
  const inventory = remapInventory && remapDepth === depth ? remapInventory : await readInventory(depth)
  return buildDirectColorReplacement({
    sites: inventory.sites,
    from: fromLiteral.rgba,
    to: toLiteral.rgba,
  })
}

/** The plan as the table renders it — colors as hex, one row per site. */
function remapPlanView(plan: RemapPlan) {
  const renamedById = new Map(plan.renames.map((rename) => [rename.siteId, rename]))
  // Every row, in the order a human would work through them: named things first, what moves
  // before what does not, most used first. Recolouring the file *is* the task — a list that
  // withheld part of it would be hiding the work rather than helping with it, and the filter
  // above the table is what makes a long one usable.
  const rank = (entry: (typeof plan.entries)[number]): number => (entry.site.kind === 'detached' ? 1 : 0)
  const ranked = [...plan.entries].sort((a, b) => {
    const kind = rank(a) - rank(b)
    if (kind !== 0) return kind
    const moved = Number(a.flags.includes('unchanged')) - Number(b.flags.includes('unchanged'))
    return moved !== 0 ? moved : b.site.usage - a.site.usage
  })

  return {
    total: plan.entries.length,
    withheld: 0,
    rows: ranked.map((entry) => ({
      id: entry.site.id,
      kind: entry.site.kind,
      name: entry.site.name,
      newName: renamedById.get(entry.site.id)?.to ?? null,
      mode: entry.site.modeName,
      usage: entry.site.usage,
      from: toHex(entry.from),
      fromAlpha: entry.from.a,
      to: toHex(entry.to),
      toAlpha: entry.to.a,
      fromFamily: entry.fromFamily,
      fromStep: entry.fromStep,
      // The panel sorts each family the way the board draws it, and needs the same lightness
      // to do it — the UI has no colour maths of its own.
      fromL: Math.round(rgbToOklch(entry.from).l * 1000),
      toFamily: entry.toFamily,
      toStep: entry.toStep,
      via: entry.via,
      deltaE: Math.round(entry.deltaE * 10) / 10,
      flags: entry.flags,
    })),
    families: plan.families,
    // The count beside the list. A caller that wants the number should not have to hold the
    // whole array to get it — a module's state holds scalars, and the digest replaces a long
    // array with a summary before anyone downstream could count it either.
    familyCount: plan.families.length,
    renames: plan.renames,
    unusedFamilies: plan.unusedFamilies,
    warnings: plan.warnings,
  }
}

/* ------------------------------------------------------------------ helpers */

function frameworkLinksFrom(options: ExportOptions, tokensOn: boolean): BaseHtmlFrameworkLinks | null {
  if (options.targetOptions.framework !== 'bootstrap') return null
  return {
    source: options.targetOptions.bootstrapSource,
    version: options.targetOptions.bootstrapVersion,
    bootstrapTokensCssFile: tokensOn ? 'css/bootstrap-tokens.css' : null,
    fidelity: options.targetOptions.bootstrapFidelity,
  }
}

/** Endonyms for the locales a designer is likely to configure. Django's own `LANG_INFO` has the
 * full table, but the generated `settings.py` must stay importable without reaching into a private
 * Django module, and an unlisted code is better shown as the code itself than as a wrong name. */
const LANGUAGE_LABELS: Record<string, string> = {
  ar: 'العربية',
  de: 'Deutsch',
  en: 'English',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  ja: '日本語',
  ko: '한국어',
  nl: 'Nederlands',
  pl: 'Polski',
  pt: 'Português',
  'pt-br': 'Português (Brasil)',
  ru: 'Русский',
  tr: 'Türkçe',
  uk: 'Українська',
  zh: '中文',
  'zh-hans': '简体中文',
}

function languageLabel(code: string): string {
  return LANGUAGE_LABELS[code.toLowerCase()] ?? code
}

/** `figma.fileKey` is given only to private plugins on Organization plans; everywhere else reading
 * it throws rather than returning undefined, and an export must not die over a URL it cannot build. */
function figmaFileKey(): string | null {
  try {
    return figma.fileKey ?? null
  } catch {
    return null
  }
}

function defaultRoots(): readonly SceneNode[] {
  return figma.currentPage.selection.length > 0 ? figma.currentPage.selection : figma.currentPage.children
}

/**
 * The components under these roots that live in another FILE, by the name the emitter gives them.
 *
 * A library component has no page in this document and never will: four of the six the payment
 * screen was missing turned out to be that, and the gap was telling a developer to add a page
 * they could not have found.
 */
/**
 * Every variable this file can see, and the local ones when the library service will not answer.
 *
 * `readAllVariables` asks Figma's team-library service, which is a network call: when it fell over
 * for an afternoon, an export that needed nothing but the open file failed outright with "check
 * your internet connection". The names are a courtesy — they turn `#101010` into
 * `var(--content-base, #101010)` — and losing them is worth a sentence in the report, not the
 * whole render.
 */
/** How long the React export waits for library variables before it ships with the ones it has. */
const LIBRARY_VARIABLES_BUDGET_MS = 30_000

async function variableNamesForExport(): Promise<{
  names: Map<string, string>
  /** The same variables as a stylesheet, so the emitted `var(--token, …)` has a table to read. */
  css: string
  gaps: string[]
}> {
  const exportOptions = await loadExportOptions()
  const asCss = (snapshot: VariableSnapshot): string =>
    emitTokenArtifacts(snapshot, tokenEmitOptionsFrom(exportOptions, readRenameMap())).css
  try {
    // Bounded: every library variable is its own round trip to Figma's team-library service, and a
    // file with a large design system enabled (412 variables in five collections, measured
    // upstream) outran the channel before a single file came back. What is not read in time is
    // named as a gap; the tokens the scope itself binds are resolved separately by the caller.
    const snapshot = await readAllVariables({
      collectionMerges: exportOptions.themeMerges.groups,
      budgetMs: LIBRARY_VARIABLES_BUDGET_MS,
    })
    return {
      names: new Map(snapshot.variables.map((one) => [one.id, one.name])),
      css: asCss(snapshot),
      gaps:
        snapshot.stoppedOn === 'budgetMs'
          ? [
              `the enabled libraries hold more variables than could be read in ${LIBRARY_VARIABLES_BUDGET_MS / 1000} s ` +
                `(${snapshot.nextOffset ?? 0} were) — tokens.css lists only those, and the tokens this screen binds; ` +
                'run the token export for the whole table',
            ]
          : [],
    }
  } catch (error) {
    const local = foldSplitThemeCollections(
      await readLocalVariables(),
      exportOptions.themeMerges.groups
    )
    return {
      names: new Map(local.variables.map((one) => [one.id, one.name])),
      css: asCss(local),
      gaps: [
        'the library variables could not be read (' +
          String((error as Error)?.message || error) +
          ') — anything bound to a library token is written as the literal value it resolves to',
      ],
    }
  }
}

async function remoteComponents(roots: readonly SceneNode[]): Promise<Set<string>> {
  const remote = new Set<string>()
  const walk = async (node: SceneNode): Promise<void> => {
    if (node.type === 'INSTANCE') {
      const main = await (node as InstanceNode).getMainComponentAsync().catch(() => null)
      if (main?.remote) {
        const owner = main.parent?.type === 'COMPONENT_SET' ? main.parent : main
        remote.add(reactComponentName(owner.name))
      }
    }
    if ('children' in node) for (const child of (node as SceneNode & ChildrenMixin).children) await walk(child)
  }
  for (const root of roots) await walk(root)
  return remote
}

/**
 * The masters behind the library instances a screen holds, when Figma will hand them over.
 *
 * `remoteComponents` was the honest answer to a question nobody could act on: four components of
 * the payment screen live in the design-system FILE, so no page of this one could supply them and
 * the export shipped four imports pointing at nothing. But a remote master is not unreadable —
 * Figma resolves it, children and variants and all — so it can be emitted like any other, and the
 * scaffold compiles and runs instead of almost running.
 *
 * A master that will not open is not an error here: it goes back to being a named gap.
 */
interface LibraryMaster {
  owner: SceneNode
  /** The variants of it this design actually instantiates, by node id. */
  used: Map<string, SceneNode>
}

async function readableMasters(roots: readonly SceneNode[]): Promise<LibraryMaster[]> {
  const found = new Map<string, LibraryMaster>()
  const walk = async (node: SceneNode): Promise<void> => {
    if (node.type === 'INSTANCE') {
      const main = await (node as InstanceNode).getMainComponentAsync().catch(() => null)
      if (main?.remote) {
        const owner = (main.parent?.type === 'COMPONENT_SET' ? main.parent : main) as SceneNode
        try {
          // The probe IS the read: touching the children is what a master that will not open
          // refuses, and refusing here costs one gap rather than the whole export.
          if ('children' in owner) void (owner as SceneNode & ChildrenMixin).children.length
          const held = found.get(owner.id) ?? { owner, used: new Map<string, SceneNode>() }
          held.used.set(main.id, main as unknown as SceneNode)
          found.set(owner.id, held)
        } catch {
          /* left to remoteComponents, which words it as a gap */
        }
      }
    }
    if ('children' in node) for (const child of (node as SceneNode & ChildrenMixin).children) await walk(child)
  }
  for (const root of roots) await walk(root)
  return [...found.values()]
}

/**
 * A set big enough that emitting all of it is not what anybody meant.
 *
 * The payment screen holds a card, the card holds a country flag, and the flag's set is every
 * country in the world: one screen came back as 350 files, nearly all of them flags. Above this
 * many variants a set reached THROUGH something else is emitted at the size it is used, and the
 * trim is named — the same narrowing the screen path has always done, said out loud.
 */
const WHOLE_SET_UP_TO = 12

/**
 * The components a page holds, wherever on it they sit.
 *
 * Taking the page's own children only was the obvious reading and the wrong one: four of the six
 * components the payment screen was missing — List-Items-Title, Exchange-Icons, To-Card-Items,
 * the Google Pay button — are nested inside frames rather than parked at the top of their page,
 * and naming the right page would still not have reached them.
 *
 * A variant is not collected on its own: it belongs to its set, which is collected whole.
 */
function componentsOn(page: PageNode): SceneNode[] {
  const found = page.findAllWithCriteria({ types: ['COMPONENT_SET', 'COMPONENT'] })
  return found.filter((node) => node.parent?.type !== 'COMPONENT_SET')
}

/**
 * Every vector the emitter will need as a file, exported.
 *
 * Only the ones `annotateVectorLeaves` did not already inline: a small icon belongs in the markup,
 * and exporting it as well would ship the same drawing twice. A vector that will not export at all
 * is left out and the emitter says so at the line — an icon quietly missing from a screen is the
 * failure this target exists to avoid.
 */
async function vectorsUnder(nodes: readonly IrNode[]): Promise<Map<string, { filename: string; svg: string }>> {
  const wanted: string[] = []
  const walk = (node: IrNode) => {
    if (node.type === 'vector' && !(node as { inlineSvg?: string }).inlineSvg) wanted.push(node.id)
    for (const child of (node as { children?: IrNode[] }).children ?? []) walk(child)
  }
  for (const node of nodes) walk(node)

  const exported = new Map<string, { filename: string; svg: string }>()
  for (const id of wanted) {
    const node = await figma.getNodeByIdAsync(id).catch(() => null)
    if (!node || !('exportAsync' in node)) continue
    try {
      const asset = await exportVectorAsset(node as unknown as Parameters<typeof exportVectorAsset>[0], 0)
      if (asset.kind === 'file') exported.set(id, { filename: asset.filename, svg: asset.svg })
    } catch {
      // Left out on purpose: the emitter's gap names the node, which is more use than an error
      // about one icon stopping a whole screen from being generated.
    }
  }
  return exported
}

/** Every node under these roots that carries a timeline, by id — read from the live nodes. */
function motionUnder(roots: readonly SceneNode[]): Map<string, MotionSnapshot> {
  const found = new Map<string, MotionSnapshot>()
  const walk = (node: SceneNode) => {
    const snapshot = readMotionData(node)
    if (snapshot && snapshot.tracks.length > 0) found.set(node.id, snapshot)
    if ('children' in node) for (const child of (node as SceneNode & ChildrenMixin).children) walk(child)
  }
  for (const root of roots) walk(root)
  return found
}

async function rootsForScope(scope: ExportScope | undefined): Promise<readonly SceneNode[]> {
  if (!scope) return defaultRoots()
  switch (scope.mode) {
    case 'selection': return figma.currentPage.selection
    case 'frame': {
      // Anywhere on the page, not only at the top of it: a screen inside a section is still that
      // screen, and looking only at the page's own children answered "nothing in that scope"
      // about a frame the caller was looking at.
      const top = figma.currentPage.children.find((node) => node.id === scope.frameId)
      if (top) return [top]
      const found = figma.currentPage.findOne((node) => node.id === scope.frameId)
      if (found) return [found]
      // …and on any OTHER page too. An agent addresses a frame by id, and the id it was handed
      // (from `document.info`, a site map, a Figma URL) is just as likely to sit on a page the
      // designer does not have open. That case used to export an empty project — base.html and
      // nothing else — and report success.
      const node = await figma.getNodeByIdAsync(scope.frameId)
      if (node && 'visible' in node) {
        const page = pageOf(node as SceneNode)
        if (page) await page.loadAsync()
        return [node as SceneNode]
      }
      return []
    }
    case 'page': return figma.currentPage.children
  }
}

function pageOf(node: BaseNode): PageNode | null {
  let parent: BaseNode | null = node.parent
  while (parent && parent.type !== 'PAGE') parent = parent.parent
  return (parent as PageNode | null) ?? null
}

/** An export whose scope resolved to nothing must say so. It used to emit `base.html` alone and
 * answer as a success, so the caller wrote an empty page and only found out by opening it. */
function requireNonEmptyScope(command: string, roots: readonly SceneNode[], scope: ExportScope | undefined): void {
  if (roots.length > 0) return
  const what =
    scope?.mode === 'frame'
      ? `no node with id "${scope.frameId}" exists in this file`
      : scope?.mode === 'selection'
        ? 'nothing is selected'
        : 'the current page has no top-level frames'
  throw new Error(`${command}: ${what} — nothing to export`)
}

async function indexSceneNodes(roots: readonly SceneNode[]): Promise<Map<string, SceneNode>> {
  const index = new Map<string, SceneNode>()
  for (const root of roots) {
    index.set(root.id, root)
    const descendants = await findAllWithCriteria(root, (node): node is SceneNode => true)
    for (const node of descendants) index.set(node.id, node)
  }
  return index
}

async function addReactionDestinationsToScene(
  pageRoots: readonly IrNode[],
  sceneNodesById: Map<string, SceneNode>
): Promise<void> {
  const missing = [...collectReactionDestinationIds(pageRoots)].filter((id) => !sceneNodesById.has(id))
  await Promise.all(
    missing.map(async (id) => {
      const node = await figma.getNodeByIdAsync(id)
      if (node && 'getCSSAsync' in node) sceneNodesById.set(id, node as SceneNode)
    })
  )
}

/** Serializes every CHANGE_TO/overlay destination that is NOT already part of an exported page
 * tree. The result is never rendered as markup — it exists so the asset pass exports the fills of
 * state variants (`backgroundImages[].assetSrc`), which the interactions emitter then references
 * instead of dropping the declaration. A destination that fails to serialize is skipped: a missing
 * hover image must not sink the export. */
async function serializeReactionDestinations(
  pageRoots: readonly IrNode[],
  sceneNodesById: ReadonlyMap<string, SceneNode>
): Promise<IrNode[]> {
  const inPages = new Set<string>()
  const index = (node: IrNode): void => {
    inPages.add(node.id)
    if ('children' in node) for (const child of node.children) index(child)
  }
  for (const root of pageRoots) index(root)

  const serialized: IrNode[] = []
  for (const id of collectReactionDestinationIds(pageRoots)) {
    if (inPages.has(id)) continue
    const scene = sceneNodesById.get(id)
    if (!scene) continue
    try {
      const node = await serializeNode(scene)
      if (node) serialized.push(node)
    } catch (error) {
      console.warn('[export] state variant did not serialize; its images will not ship', id, error)
    }
  }
  return serialized
}

async function collectThemableSets(sceneNodesById: ReadonlyMap<string, SceneNode>): Promise<ThemableSetData[]> {
  const setsById = new Map<string, ComponentSetNode>()
  for (const node of sceneNodesById.values()) {
    if (node.type !== 'INSTANCE') continue
    try {
      const main = await node.getMainComponentAsync()
      const parent = main?.parent
      if (parent?.type === 'COMPONENT_SET' && !setsById.has(parent.id)) setsById.set(parent.id, parent)
    } catch { /* skip */ }
  }
  const sets: ThemableSetData[] = []
  for (const set of setsById.values()) {
    try {
      const kind = matchBootstrapComponent(set.name, { key: set.key, properties: [] }, (name) => name)?.kind
      if (kind !== 'button') continue
      const variants: ThemableVariantData[] = []
      for (const child of set.children) {
        if (child.type !== 'COMPONENT') continue
        const css = await child.getCSSAsync()
        const smoothing = (child as { cornerSmoothing?: number }).cornerSmoothing ?? 0
        if (smoothing > 0 && css['border-radius']) css['border-radius'] = scaleBorderRadius(css['border-radius'], smoothing)
        const label = child.findOne((descendant) => descendant.type === 'TEXT')
        const labelCss = label ? await label.getCSSAsync() : null
        variants.push({ name: child.name, css, labelCss })
      }
      if (variants.length > 0) sets.push({ kind, setName: set.name, variants })
    } catch { /* skip */ }
  }
  return sets
}

function hasFigmaMotionApi(): boolean {
  return Boolean((figma as unknown as { motion?: unknown }).motion)
}

function collectMotionExportNodes(sceneNodesById: ReadonlyMap<string, SceneNode>): MotionExportNode[] {
  const nodes: MotionExportNode[] = []
  for (const node of sceneNodesById.values()) {
    const snapshot = readMotionData(node)
    if (snapshot && snapshot.tracks.length > 0) nodes.push({ nodeId: node.id, snapshot })
  }
  return nodes
}

function buildMotionExport(
  sceneNodesById: ReadonlyMap<string, SceneNode>,
  modules: ExportModules
): MotionExportArtifacts {
  if (!modules.animation || !hasFigmaMotionApi()) return EMPTY_MOTION_EXPORT_ARTIFACTS
  return emitMotionExportArtifacts(collectMotionExportNodes(sceneNodesById))
}

async function extractAllStrings(roots: readonly SceneNode[]): Promise<ExtractedEntry[]> {
  const catalog = new Map<string, ExtractedEntry>()
  for (const root of roots) {
    for (const entry of await extractStrings(root)) {
      const key = translationKey(entry.msgctxt, entry.msgid)
      const existing = catalog.get(key)
      if (existing) {
        existing.references.push(...entry.references)
        existing.nodeIds.push(...entry.nodeIds)
        if (!existing.comment.includes(entry.comment)) existing.comment += `; ${entry.comment}`
        continue
      }
      catalog.set(key, entry)
    }
  }
  return [...catalog.values()]
}

let lastScanIndex = new Map<string, SceneNode>()

/* ------------------------------------------------------------------ graph reading (design-tokens target) */

function serializeBoundVars(bv: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof bv !== 'object' || bv === null) return out
  const fields = ['fontFamily', 'fontStyle', 'fontWeight', 'fontSize', 'letterSpacing', 'lineHeight', 'paragraphSpacing', 'paragraphIndent']
  for (const field of fields) {
    const raw = (bv as Record<string, unknown>)[field]
    const b = Array.isArray(raw) ? raw[0] : raw
    if (typeof b === 'object' && b !== null && typeof (b as Record<string, unknown>).id === 'string') {
      out[field] = (b as Record<string, string>).id
    }
  }
  return out
}

const fontKey = (f: FontName): string => `${f.family}\x00${f.style}`

interface FontFacts { weight: number; italic: boolean }

/**
 * Figma exposes no weight on TextStyle — only `fontName.style`, a display string
 * ("Bold", "Book", "Md", "700", a variable-font instance name…). Guessing the number
 * from that string silently mislabels faces, and a wrong number written back through
 * `setBoundVariable('fontWeight', …)` re-resolves the style to a *different* face.
 * So probe the real face: apply each font to a throwaway text node and read what
 * Figma itself reports. Anything we can't probe falls back to the name heuristic.
 */
async function probeFontFacts(styles: readonly TextStyle[]): Promise<Map<string, FontFacts>> {
  const facts = new Map<string, FontFacts>()
  const fonts = new Map<string, FontName>()
  for (const s of styles) {
    if (!s.fontName || typeof s.fontName.family !== 'string') continue
    fonts.set(fontKey(s.fontName), { family: s.fontName.family, style: s.fontName.style })
  }
  if (fonts.size === 0 || figma.editorType === 'dev') return facts

  let probe: TextNode | null = null
  try {
    probe = figma.createText()
    probe.name = '[allcrew-channel] font probe'
    probe.visible = false
    for (const [key, fontName] of fonts) {
      try {
        await figma.loadFontAsync(fontName)
        probe.fontName = fontName
        probe.characters = 'A'
        const segment = probe.getStyledTextSegments(['fontWeight', 'fontStyle'])[0]
        const weight = segment ? segment.fontWeight : probe.fontWeight
        if (typeof weight === 'number' && isFinite(weight) && weight > 0) {
          facts.set(key, { weight, italic: segment ? segment.fontStyle === 'ITALIC' : false })
        }
      } catch { /* missing or unloadable font — heuristic fallback */ }
    }
  } catch { /* node creation unavailable — heuristic fallback */ }
  finally { if (probe) { try { probe.remove() } catch { /* ignore */ } } }
  return facts
}

/**
 * The token graph the package is built from.
 *
 * Local variables only, unless asked otherwise. The reason is cost: library variables come from
 * Figma's team-library service one import at a time - 48 seconds on a file with 213 of them - and
 * a file that owns its tokens needs none of that. But a file that merely CONSUMES a library owns
 * almost nothing, and the package it produced was a handful of stray local colours with no theme
 * in it at all. `includeLibraries` is how that file gets its own design system; `libraryNote`
 * is how the other one finds out there was something to include.
 */
/** The person's saved export settings with the FILE's token config over them (see
 * tokens/file-config.ts): what the tokens are is the file's to say, wherever it is opened. */
async function loadExportOptions(): Promise<ExportOptions> {
  return applyFileTokenConfig(normalizeExportOptions(await figma.clientStorage.getAsync(EXPORT_OPTIONS_KEY)), readFileTokenConfig())
}

/**
 * What the Tokens settings screen draws — the mapping in force and what it ships.
 *
 * In force means: the one pinned in the file; else the file's older settings (collection roles,
 * theme axes) read as a mapping, so a file set up before the screen existed opens as it exports;
 * else one suggested from what the designers set up. Only a pinned mapping is a decision — the
 * screen says which of the three it is showing, and the first save pins it.
 */
/**
 * The variables the file's aliases reach outside it, for the Tokens screen, kept for the
 * session. Following them is a lookup per alias — in a file consuming a library, hundreds of
 * network reads — and the screen asks on every click. Read again only when the set of aliases
 * changes; a library edited meanwhile shows its new values on the next export, which reads afresh.
 */
let aliasTargetsCache: { key: string; targets: VariableSnapshot & { unresolved?: number } } | null = null
async function screenAliasTargets(local: VariableSnapshot): Promise<VariableSnapshot & { unresolved?: number }> {
  const known = new Set(local.variables.map((v) => v.id))
  const outside = new Set<string>()
  const walk = (value: unknown): void => {
    if (value && typeof value === 'object') {
      if ((value as { type?: string }).type === 'VARIABLE_ALIAS' && typeof (value as { id?: unknown }).id === 'string') {
        if (!known.has((value as { id: string }).id)) outside.add((value as { id: string }).id)
      } else for (const inner of Object.values(value as Record<string, unknown>)) walk(inner)
    }
  }
  for (const v of local.variables) for (const value of Object.values(v.valuesByMode)) walk(value)
  const key = [...outside].sort().join('|')
  if (aliasTargetsCache?.key === key) return aliasTargetsCache.targets
  // Bounded: the screen answers within seconds even in a file whose library stopped publishing
  // what it points at. What it could not reach is said, and kept, like the rest, for the session.
  const targets = await readAliasTargets(local, { lookupMs: 2000, budgetMs: 6000 }).catch(() => ({ collections: [], variables: [] }))
  aliasTargetsCache = { key, targets }
  return targets
}

async function mappingAnswer(collection?: string, draft?: unknown, suggest = false, file?: string) {
  // The package follows aliases onto variables the file no longer lists (deleted ones keep their
  // ids) and libraries by id; the screen does too, or its preview would show
  // `var(--variableid-…)` where the download has the colour.
  const local = await readLocalVariables()
  const targets = await screenAliasTargets(local)
  // Read from the file each time — local reads, unlike the walk — so an edit shows at once.
  const settled = await settleUnreachedAliases(local.variables, new Set([...local.variables.map((v) => v.id), ...targets.variables.map((v) => v.id)]))
  const snapshot = { ...local, collections: [...local.collections, ...targets.collections], variables: [...settled.variables, ...targets.variables] }
  const pinned = readFileTokenConfig()
  const options = await loadExportOptions()
  const problems: string[] = []
  let mapping: TokenMapping
  let source: 'pinned' | 'settings' | 'suggested' | 'draft'
  if (suggest) {
    mapping = suggestMapping(local)
    source = 'suggested'
  } else if (draft !== undefined && draft !== null) {
    const checked = normalizeMapping(draft)
    problems.push(...checked.problems)
    mapping = checked.mapping ?? suggestMapping(local)
    source = 'draft'
  } else if (pinned?.mapping) {
    mapping = pinned.mapping
    source = 'pinned'
  } else {
    const fromSettings = mappingFromSettings(options.tokens, local)
    mapping = fromSettings ?? suggestMapping(local)
    source = fromSettings ? 'settings' : 'suggested'
  }
  problems.push(...mappingFileProblems(local, mapping))
  const tokens = { ...options.tokens, ...mappingToSettings(mapping) }
  delete tokens.structure
  const summary = summarizeExport(snapshot, tokenEmitOptionsFrom({ ...options, tokens }, readRenameMap()), file, tokens.cssModulesGlobal)
  const aliasNote = unreachedAliasNote(settled.settled, settled.left)
  if (aliasNote) summary.notes = [...summary.notes, aliasNote]
  return {
    mapping,
    source,
    problems,
    view: describeMapping(local, mapping, { collection, resolve: targets }),
    summary,
    access: {
      editable: figma.editorType !== 'dev',
      // A mapping is saved in the file: a preview's "use" replaces it, and the screen says so.
      pinned: Boolean(pinned?.mapping),
      // An export structure an agent pinned is not something the screen can show; saving a
      // mapping replaces it, and the screen says so before anyone does.
      agentStructure: Boolean(pinned?.structure),
    },
  }
}

async function readGraph(
  includeLibraries = false,
  collectionMerges: readonly CollectionMerge[] = []
): Promise<{ graph: TokenGraph; libraryNote?: string; aliasNote?: string }> {
  const [collections, variables, textStyles, effectStyles] = await Promise.all([
    figma.variables.getLocalVariableCollectionsAsync(),
    figma.variables.getLocalVariablesAsync(),
    typeof figma.getLocalTextStylesAsync === 'function' ? figma.getLocalTextStylesAsync() : Promise.resolve([]),
    typeof figma.getLocalEffectStylesAsync === 'function' ? figma.getLocalEffectStylesAsync() : Promise.resolve([]),
  ])
  const fontFacts = await probeFontFacts(textStyles)
  // A theme split across `theme` + `theme-dark` (Figma's free plan caps a collection at one
  // mode) is folded back into one two-mode collection here, so every target downstream builds
  // the same package it would from a paid-plan file.
  // Imported before the fold, so a library theme split across two collections is folded with the
  // local ones rather than beside them.
  // The import is a network round trip per variable - a minute and more on a real library - and
  // without a running count the panel sits on "0 variables" looking broken. Throttled, because
  // a message per import is hundreds of panel redraws for a number nobody reads that fast.
  let lastProgressAt = 0
  const onProgress = (done: number, total: number): void => {
    const now = Date.now()
    if (done < total && done > 0 && now - lastProgressAt < 200) return
    lastProgressAt = now
    postToUi({ type: 'TOKENS_PROGRESS', done, total })
  }
  const library = includeLibraries ? await readLibraryVariables({ onProgress }).catch(() => null) : null
  // Whatever the sweep did not cover — a library not enabled in this file, a sweep that failed, or
  // no sweep at all — the aliases still name their targets, and the file can hand those over by id.
  const aliasTargets = await readAliasTargets({
    collections: [
      ...collections.map((c) => ({ id: c.id, name: c.name, defaultModeId: c.defaultModeId, modes: [] })),
      ...(library?.collections ?? []),
    ],
    variables: [
      ...variables.map((v) => ({
        id: v.id,
        key: v.key,
        name: v.name,
        collectionId: v.variableCollectionId,
        scopes: v.scopes,
        resolvedType: v.resolvedType,
        valuesByMode: v.valuesByMode,
      })),
      ...(library?.variables ?? []),
    ],
    // Bounded: a library that stopped handing its variables to this file (a consumer file's aliases
    // onto it) hangs a lookup for minutes and still answers nothing; those are settled below.
  }, { lookupMs: 3000, budgetMs: 30_000 }).catch(() => ({ collections: [], variables: [] }))
  const outside = {
    collections: [...(library?.collections ?? []), ...aliasTargets.collections],
    variables: [...(library?.variables ?? []), ...aliasTargets.variables],
  }
  const reached = new Set([...variables.map((v) => v.id), ...outside.variables.map((v) => v.id)])
  const settledLocal = await settleUnreachedAliases(
    variables.map((v) => ({ id: v.id, name: v.name, collectionId: v.variableCollectionId, valuesByMode: v.valuesByMode })),
    reached
  )
  const valuesOf = new Map(settledLocal.variables.map((v) => [v.id, v.valuesByMode]))
  const aliasNote = unreachedAliasNote(settledLocal.settled, settledLocal.left)
  const libraryNote = includeLibraries ? undefined : await libraryCollectionsNote()
  const graph = foldSplitThemeCollections({
    fileName: figma.root.name,
    collections: collections
      .map((c) => {
        let generated = false
        try { generated = c.getPluginData('allcrew-channel-typo-collection') === '1' } catch { /* ignore */ }
        return {
          id: c.id,
          name: c.name,
          defaultModeId: c.defaultModeId,
          modes: (c.modes || []).map((m) => ({ modeId: m.modeId, name: m.name })),
          generated,
        }
      })
      // A library collection imported into this file has a local id, so a collection reached both
      // ways would otherwise appear twice with the same variables under it.
      .concat(
        outside.collections
          .filter((entry: CollectionEntry) => !collections.some((local) => local.id === entry.id))
          .map((entry: CollectionEntry) => ({ ...entry, generated: false }))
      ),
    variables: variables
      .map((v) => ({
        id: v.id,
        name: v.name,
        collectionId: v.variableCollectionId,
        resolvedType: v.resolvedType,
        valuesByMode: valuesOf.get(v.id) ?? v.valuesByMode,
        // Scopes are the designer's own "where may this be applied" — DESIGN.md prefers them over
        // guessing the role from the token name.
        scopes: v.scopes,
      }))
      .concat(
        outside.variables
          .filter((entry: VariableEntry) => !variables.some((local) => local.id === entry.id))
          .map((entry: VariableEntry) => ({
            id: entry.id,
            name: entry.name,
            collectionId: entry.collectionId,
            resolvedType: entry.resolvedType,
            valuesByMode: entry.valuesByMode,
            scopes: entry.scopes,
          }))
      ),
    textStyles: textStyles.map((t) => ({
      id: t.id,
      name: t.name,
      fontName: writableFont(t.fontName) ?? null,
      fontWeight: t.fontName ? fontFacts.get(fontKey(t.fontName))?.weight : undefined,
      italic: t.fontName ? fontFacts.get(fontKey(t.fontName))?.italic : undefined,
      fontSize: t.fontSize,
      lineHeight: t.lineHeight,
      letterSpacing: t.letterSpacing,
      paragraphSpacing: t.paragraphSpacing,
      paragraphIndent: t.paragraphIndent,
      boundVariables: serializeBoundVars(t.boundVariables),
    })),
    // Shadows/blurs live in effect styles, not variables — without this pass a focus ring or an
    // elevation scale never reaches the token package at all.
    effectStyles: effectStyles.map((style) => ({
      id: style.id,
      name: style.name,
      effects: (style.effects || []).map((effect) => {
        const shadow = effect as Partial<DropShadowEffect>
        return {
          type: effect.type,
          color: shadow.color ? { r: shadow.color.r, g: shadow.color.g, b: shadow.color.b, a: shadow.color.a } : null,
          offset: shadow.offset ? { x: shadow.offset.x, y: shadow.offset.y } : null,
          radius: (effect as { radius?: number }).radius,
          spread: shadow.spread,
          visible: (effect as { visible?: boolean }).visible,
        }
      }),
    })),
  }, collectionMerges)
  return { graph, ...(libraryNote ? { libraryNote } : {}), ...(aliasNote ? { aliasNote } : {}) }
}

/**
 * "Your theme is in a library, and this package does not have it."
 *
 * One call to the team-library service - the collection list, not the variables in them - so a
 * file whose tokens are all remote stops silently exporting a package with no theme in it. The
 * call can fail (no network, no library access) and that is not worth a word: the note exists to
 * ADD information, never to explain its own absence.
 */
async function libraryCollectionsNote(): Promise<string | undefined> {
  try {
    const available = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()
    if (!available || available.length === 0) return undefined
    const names = available.map((one) => one.name).join(', ')
    // Not "turn the switch on": since readAliasTargets every alias into a library already resolves
    // to its value, and the switch would pour whole libraries into the package (with `-2` names
    // where two of them overlap). It is only for exporting a library's own collections.
    return (
      `Values this file takes from enabled libraries (${names}) are already substituted into its tokens. ` +
      'Turn on Settings → Tokens → Include library variables only to export those libraries\' own collections as well'
    )
  } catch {
    return undefined
  }
}

/* ------------------------------------------------------------------ component documentation */

/** Widest a preview may get. A 32-variant button sheet is downscaled to fit; anything narrower is
 * left alone rather than blown up to this width. */
const PREVIEW_MAX_WIDTH = 1600
/** Upper bound on upscaling: a 16px icon is worth 2x (crisp on a HiDPI screen), not 100x. */
const PREVIEW_MAX_SCALE = 2
/** Ceiling on preview bytes per export (Settings → Documentation → Preview budget) — beyond it the
 * remaining components ship without an image (and say so) rather than producing a package nobody
 * can open. Deliberately the ONLY cap: the count is whatever the file has, since the user opted
 * into the capture and a component without a picture is exactly what they asked to avoid. Capture
 * order is document order, so which components fall past the budget is stable across re-exports
 * instead of churning the diff. */

/**
 * Export scale for one node. A fixed `WIDTH` constraint would upscale every small component to that
 * width (a 24px icon shipped as an 800px PNG) and there is no point paying for those pixels — so
 * the scale is derived from the node's own width and clamped at both ends.
 */
function previewScale(width: number): number {
  if (!isFinite(width) || width <= 0) return 1
  return Math.max(0.25, Math.min(PREVIEW_MAX_SCALE, PREVIEW_MAX_WIDTH / width))
}

function previewPath(name: string, id: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `previews/${slug || 'component'}--${id.replace(/[^a-zA-Z0-9]+/g, '-')}.png`
}

function componentPropertiesOf(node: ComponentSetNode | ComponentNode): ComponentProperty[] {
  let definitions: ComponentPropertyDefinitions = {}
  try {
    // Throws on a variant CHILD (never on a set or a lone component) — stay defensive anyway.
    definitions = node.componentPropertyDefinitions ?? {}
  } catch {
    return []
  }
  return Object.keys(definitions).map((rawName) => {
    const definition = definitions[rawName]
    return {
      // Figma suffixes non-variant props with `#<id>`; the designer never sees that part.
      name: rawName.split('#')[0].trim(),
      type: definition.type,
      options: definition.variantOptions ? [...definition.variantOptions] : undefined,
      defaultValue: definition.defaultValue === undefined ? undefined : String(definition.defaultValue),
    }
  })
}

/** The documentable unit is the SET (it owns the description); a component outside a set is its own. */
function isDocumentableComponent(node: SceneNode): node is ComponentSetNode | ComponentNode {
  if (node.type === 'COMPONENT_SET') return true
  return node.type === 'COMPONENT' && node.parent?.type !== 'COMPONENT_SET'
}

interface ComponentDocsResult {
  docs: ComponentDoc[]
  /** `previews/*.png` bytes to ship alongside `COMPONENTS.md`. */
  files: Record<string, Uint8Array>
  /** Said when the walk stopped short: which pages it read, and why the rest are missing. */
  note?: string
}

/** How long the token package waits for its component docs. Loading a large file's pages can
 * take minutes, or never settle — and a cold 32-page design system takes 35-60 s — and the
 * tokens must not wait on that forever. Pages are read in batches against a deadline 15 s inside
 * this, so a slow file ships a partial COMPONENTS.md that says what is missing; this outer
 * ceiling only catches a page that hangs. It stays under the bridge's 180 s call ceiling with
 * room for the token build. */
const COMPONENT_DOCS_BUDGET_MS = 100_000
/** Held back from an agent run's own deadline for building the package after the docs. */
const COMPONENT_DOCS_RESERVE_MS = 20_000

/** The file's pinned documentation settings (docs.configure) over this person's saved ones:
 * what the documentation half of a package is, is the file's to say, wherever it is opened. */
function withFileDocs<T extends { docs: { componentDocs: boolean; componentPreviews: boolean; previewBudgetMb: number } }>(options: T): T {
  return applyFileDocsConfig(options, readFileDocsConfig(figma.root as unknown as SharedDataHost))
}


/**
 * Reads every local component's "Component configuration": the markdown description, the
 * documentation link and the property definitions — plus, optionally, a PNG of the master so the
 * text has something to point at.
 *
 * `nodes` limits the collection to a known set (the Django export documents what it actually
 * shipped); omitted, the whole file is scanned, which is what a token/library export wants.
 */
async function collectComponentDocs(
  withPreviews: boolean,
  budgetMb: number,
  nodes?: readonly (ComponentSetNode | ComponentNode)[],
  /** Stop here and ship what was read — a partial COMPONENTS.md beats none (see the note). */
  deadline: number = Number.POSITIVE_INFINITY
): Promise<ComponentDocsResult> {
  const budgetBytes = Math.max(1, budgetMb) * 1024 * 1024
  const files: Record<string, Uint8Array> = {}
  // These previews go into the panel's own zip, not into an agent reply: the designer's
  // documentation budget is the limit, not the transport cap.
  const previewGuard = new ExportGuard({ budgetBytes, transport: false })
  let targets: (ComponentSetNode | ComponentNode)[]
  let loadMs = 0
  let findMs = 0
  const unreadPages: string[] = []
  const collectStarted = Date.now()
  if (nodes) {
    targets = [...nodes]
  } else {
    // Page by page, four at a time, and collected as each batch loads — not one document-wide
    // load and search. A plugin session starts with only the open page loaded (every rebuild or
    // reopen is a cold start), and an all-or-nothing wait on a big file shipped no COMPONENTS.md
    // at all. Now the pages read before the deadline are documented, the rest are named, and the
    // session keeps them loaded — the next export finishes the job. A failing page is named too,
    // instead of failing the whole package. Per-page search needs no document-wide gate.
    targets = []
    const pages = figma.root.children.slice()
    const BATCH = 4
    for (let start = 0; start < pages.length; start += BATCH) {
      const batch = pages.slice(start, start + BATCH)
      if (Date.now() > deadline) {
        unreadPages.push(...batch.map((page) => page.name))
        continue
      }
      await checkpoint()
      const loadStarted = Date.now()
      const loaded = await Promise.all(
        batch.map(async (page) => {
          try {
            await page.loadAsync()
            return page
          } catch {
            try {
              await page.loadAsync()
              return page
            } catch {
              unreadPages.push(page.name)
              return null
            }
          }
        })
      )
      const batchLoad = Date.now() - loadStarted
      loadMs += batchLoad
      const findStarted = Date.now()
      for (const page of loaded) {
        if (!page) continue
        targets.push(...(await findAllByTypes<ComponentSetNode | ComponentNode>(page, ['COMPONENT_SET', 'COMPONENT'])).filter(isDocumentableComponent))
      }
      const batchFind = Date.now() - findStarted
      findMs += batchFind
      postToUi({ type: 'COMPONENT_DOCS_PROGRESS', pages: Math.min(start + BATCH, pages.length), of: pages.length, components: targets.length, loadMs: batchLoad, findMs: batchFind, elapsedMs: Date.now() - collectStarted })
    }
  }
  const readStarted = Date.now()

  const pageNameById = new Map<string, string>()
  const pageOf = (node: BaseNode): string | undefined => {
    let current: BaseNode | null = node
    while (current && current.type !== 'PAGE') current = current.parent
    if (!current) return undefined
    if (!pageNameById.has(current.id)) pageNameById.set(current.id, current.name)
    return pageNameById.get(current.id)
  }

  const docs: ComponentDoc[] = []
  for (const node of targets) {
    let description = ''
    let links: string[] = []
    try {
      // `descriptionMarkdown` is what the rich-text Component configuration editor writes; the
      // plain `description` is the legacy field and stays as the fallback.
      description = (node.descriptionMarkdown || node.description || '').trim()
      links = (node.documentationLinks ?? []).map((link) => link.uri).filter(Boolean)
    } catch { /* unreadable — keep the component, lose the prose */ }

    const doc: ComponentDoc = {
      id: node.id,
      name: node.name,
      page: pageOf(node),
      description,
      links,
      properties: componentPropertiesOf(node),
      variantCount: node.type === 'COMPONENT_SET' ? node.children.length : undefined,
    }

    if (withPreviews) {
      const gate = await previewGuard.beforeRender(docs.length)
      if (!gate.include) {
        doc.previewError =
          `the ${budgetMb} MB preview budget for this export is spent — raise it in Settings → Documentation`
      } else {
        try {
          const scale = previewScale(node.width)
          const pixels = pixelRefusal(node, { type: 'SCALE', value: scale }, previewGuard.maxPixels)
          if (pixels.error) throw new Error(pixels.error)
          const preflight = previewGuard.preflightRaster(pixels.render, docs.length)
          if (!preflight.include) {
            throw new Error(
              preflight.firstItemTooLarge
                ? 'this preview cannot fit the documentation preview budget — lower preview density or raise the budget'
                : `the ${budgetMb} MB preview budget for this export is spent — raise it in Settings → Documentation`
            )
          }
          const bytes = await node.exportAsync({
            format: 'PNG',
            constraint: { type: 'SCALE', value: scale },
          })
          const admitted = previewGuard.admit(bytes.length, docs.length)
          if (!admitted.include) {
            doc.previewError =
              admitted.firstItemTooLarge
                ? 'this preview is too large for the export budget — lower preview density or raise the documentation budget'
                : `the ${budgetMb} MB preview budget for this export is spent — raise it in Settings → Documentation`
          } else {
            const path = previewPath(node.name, node.id)
            files[path] = bytes
            doc.preview = path
          }
        } catch (error) {
          doc.previewError = error instanceof Error ? error.message : String(error)
        }
      }
    }

    docs.push(doc)
    if (withPreviews) {
      postToUi({ type: 'COMPONENT_PREVIEW_PROGRESS', done: docs.length, total: targets.length })
    }
    await checkpoint()
    if (Date.now() > deadline && docs.length < targets.length) break
  }
  const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`
  const timing = `pages ${seconds(loadMs)}, search ${seconds(findMs)}, reading ${seconds(Date.now() - readStarted)}`
  if (docs.length < targets.length || unreadPages.length > 0) {
    const parts = [
      docs.length < targets.length ? `${docs.length} of the ${targets.length} components found` : `${docs.length} components`,
      unreadPages.length > 0 ? `${unreadPages.length} page(s) not read yet: ${unreadPages.slice(0, 8).join(', ')}${unreadPages.length > 8 ? ', …' : ''}` : '',
    ].filter(Boolean)
    return {
      docs,
      files,
      note: `COMPONENTS.md is partial — ${parts.join('; ')} (${timing}). The pages read so far stay loaded in this session: export again to complete it${withPreviews ? '; previews are the slow part — lower their budget or turn them off in Settings → Documentation' : ''}`,
    }
  }
  return { docs, files }
}

/* ------------------------------------------------------------------ sandbox entry */

const TYPO_COLLECTION_PLUGIN_KEY = 'allcrew-channel-typo-collection'

export interface TypographyGenReport {
  collection: string
  created: number
  bound: number
  failed: number
  failures: string[]
  replaced: number
}

function createTypographyVariable(name: string, collection: VariableCollection, type: VariableResolvedDataType): Variable {
  try {
    return figma.variables.createVariable(name, collection, type)
  } catch {
    return figma.variables.createVariable(name, collection.id, type)
  }
}

async function generateTypographyVariables(options: unknown): Promise<TypographyGenReport> {
  if (figma.editorType === 'dev') throw new Error("Switch to Design mode — Dev Mode can't create variables.")
  const { graph } = await readGraph()
  const opts = normalizeExportOptions(options)
  const plan: TypographyPlan = planTypographyVariables(graph, { typoNaming: opts.tokens.typoNaming })
  if (plan.variables.length === 0) throw new Error('No text styles with bindable values found.')

  let replaced = 0
  for (const c of await figma.variables.getLocalVariableCollectionsAsync()) {
    let mine = false
    try { mine = c.getPluginData(TYPO_COLLECTION_PLUGIN_KEY) === '1' } catch { /* ignore */ }
    if (mine) { try { c.remove(); replaced++ } catch { /* ignore */ } }
  }

  const collection = figma.variables.createVariableCollection(plan.collectionName)
  try { collection.setPluginData(TYPO_COLLECTION_PLUGIN_KEY, '1') } catch { /* ignore */ }
  const modeId = collection.modes[0].modeId
  const byName: Record<string, Variable> = {}
  for (const spec of plan.variables) {
    const v = createTypographyVariable(spec.name, collection, spec.type as VariableResolvedDataType)
    v.setValueForMode(modeId, spec.value as VariableValue)
    try { v.scopes = spec.scopes } catch { /* ignore */ }
    byName[spec.name] = v
  }

  const styleById: Record<string, TextStyle> = {}
  const localStyles = await figma.getLocalTextStylesAsync()
  for (const s of localStyles) styleById[s.id] = s
  // Font-field bindings re-resolve the face, which needs the font loaded first.
  for (const s of localStyles) {
    if (!s.fontName) continue
    try { await figma.loadFontAsync(s.fontName) } catch { /* missing font — the bind below will report it */ }
  }

  let bound = 0, failed = 0
  const failures: string[] = []
  for (const b of plan.bindings) {
    const style = styleById[b.styleId], variable = byName[b.varName]
    if (!style || !variable) { failed++; continue }
    const field = b.field as VariableBindableTextField
    // The whole FontName, axes included: a variable style put back without its variationSettings
    // would return at the named instance's weight instead of the one the designer set.
    const before = style.fontName ?? null
    try {
      style.setBoundVariable(field, variable)
      // Binding a font field can silently swap the face to one Figma likes better.
      // The style must keep the face the designer chose — otherwise roll the bind back.
      const after = style.fontName
      if (
        before &&
        after &&
        (after.family !== before.family ||
          after.style !== before.style ||
          JSON.stringify(after.variationSettings) !== JSON.stringify(before.variationSettings))
      ) {
        style.setBoundVariable(field, null)
        try { style.fontName = before } catch { /* ignore */ }
        failed++
        if (failures.length < 8) failures.push(`${b.styleName} · ${b.field}: would change ${before.family} ${before.style} → ${after.family} ${after.style}`)
        continue
      }
      bound++
    } catch (e) { failed++; if (failures.length < 8) failures.push(`${b.styleName} · ${b.field}: ${String((e as Error)?.message || e)}`) }
  }
  return { collection: plan.collectionName, created: plan.variables.length, bound, failed, failures, replaced }
}

/**
 * Dev Mode's codegen panel is the second entrance to the same pipeline.
 *
 * Not a second emitter: the designer's button and the agent's `EMIT_REACT` and this all go
 * through `emitReact`, so a developer reading the panel and a developer reading the repository
 * cannot be looking at different code. What the panel shows is the same screen, narrowed to what
 * is selected.
 *
 * A codegen plugin has no UI — showing one here would open the export panel over Dev Mode's own.
 */
const UI_SIZE = { width: 420, height: 660 } as const
const UI_BOUNDS = { minWidth: 340, maxWidth: 1240, minHeight: 320, maxHeight: 1200 } as const

function clampUiSize(raw: unknown): { width: number; height: number } {
  const value = raw && typeof raw === 'object' ? raw as { width?: unknown; height?: unknown } : {}
  const width = typeof value.width === 'number' && Number.isFinite(value.width) ? value.width : UI_SIZE.width
  const height = typeof value.height === 'number' && Number.isFinite(value.height) ? value.height : UI_SIZE.height
  return {
    width: Math.round(Math.min(UI_BOUNDS.maxWidth, Math.max(UI_BOUNDS.minWidth, width))),
    height: Math.round(Math.min(UI_BOUNDS.maxHeight, Math.max(UI_BOUNDS.minHeight, height))),
  }
}

/** A quick action may run before the plugin has a panel. */
let panelOpen = false
setPanelUp(false)

if (figma.mode !== 'textreview') void nativeLocale.read(figma.clientStorage)

if (figma.mode === 'textreview') {
  // The headless reviewer Figma runs beside the open file: no panel, no channel — it answers
  // "what is wrong with this text" from the rules in storage, and leaves a note of what it
  // flagged for the panel's event feed.
  startTextReview()
} else if (figma.mode === 'codegen') {
  // The panel stays hidden — Dev Mode has its own — but it is loaded, so the agent channel the
  // panel hosts reaches the file in Dev Mode's code view too. `showUI` is refused only inside the
  // generate callback, not here.
  try {
    figma.showUI(__html__, { visible: false, themeColors: true })
    panelOpen = true
    setPanelUp(true)
    listenEverywhere()
  } catch (error) {
    console.warn('[codegen] no hidden panel, so no agent channel here', error)
  }
  figma.codegen.on('preferenceschange', async (event) => {
    recordEvent({ kind: 'CODEGEN_PREFERENCE', data: { propertyName: event.propertyName } })
  })
  figma.codegen.on('generate', async ({ node }) => {
    try {
      const ir = await serializeNode(node)
      if (!ir) return [{ title: 'React', code: `// ${node.name} (${node.type}) has nothing to render`, language: 'TYPESCRIPT' }]
      const sceneNodesById = await indexSceneNodes([node])
      const snapshot = await readAllVariables()
      const variableNamesById = new Map(snapshot.variables.map((variable) => [variable.id, variable.name]))
      await annotateVectorLeaves([ir], sceneNodesById as unknown as ReadonlyMap<string, AssetSourceNode>)
      const { files, gaps } = await emitReact([ir], sceneNodesById, variableNamesById, {
        fileKey: figma.fileKey ?? undefined,
        fileName: figma.root.name,
      })

      // The unit the developer picked in Dev Mode's settings — px, or rem at the scale the manifest
      // declares (16 unless they changed it). The emitter thinks in pixels; the CSS is converted
      // on the way out.
      const preferences = figma.codegen.preferences
      const scale = preferences.unit === 'SCALED' ? (preferences.scaleFactor ?? 16) : null
      const results: CodegenResult[] = []
      for (const [path, contents] of Object.entries(files)) {
        if (path.endsWith('.tsx')) results.push({ title: path, code: contents, language: 'TYPESCRIPT' })
        else if (path.endsWith('.css')) results.push({ title: path, code: scale ? scaleCssUnits(contents, scale) : contents, language: 'CSS' })
        else if (path.endsWith('.json')) results.push({ title: path, code: contents, language: 'JSON' })
      }
      // The gaps go in the panel too, and first: this is where a developer is looking when they
      // wonder why something is missing.
      if (gaps.length > 0) {
        results.unshift({
          title: `${gaps.length} thing(s) this could not translate`,
          code: gaps.map((one) => `// ${one}`).join('\n'),
          language: 'TYPESCRIPT',
        })
      }
      return results
    } catch (error) {
      return [{ title: 'React', code: `// ${String((error as Error)?.message || error)}`, language: 'TYPESCRIPT' }]
    }
  })
  // The code names styles and tokens, so a style a collaborator edits while a developer is reading
  // it has to show up — Figma regenerates on selection and preference changes, not on this.
  figma.on('stylechange', () => figma.codegen.refresh())
} else {
  listenEverywhere()
  /* The panel opens on `run`, not at load. A Tab in quick actions runs the plugin in query mode
   * first — reading allowed, nothing visible — and `run` is what ends it; a menu launch fires
   * `run` at once with no parameters. A launch that sees neither `run` nor a parameter request
   * within a second opens the panel anyway: a plugin that stays invisible because an event did
   * not come is the one failure worse than a premature panel. */
  let queried = false
  const fallback = setTimeout(() => {
    if (!queried) openPanel()
  }, 1_000)
  figma.parameters.on('input', ({ key, query, result }) => {
    queried = true
    if (key === 'command') result.setSuggestions(suggestCommands(UI_COMMANDS, query))
    else {
      const parsed = parseQuickParams(query)
      if ('problem' in parsed) result.setError(quickProblem(parsed.problem))
      else result.setSuggestions([])
    }
  })
  figma.on('run', ({ parameters }) => {
    clearTimeout(fallback)
    openPanel()
    if (parameters?.command) void runQuickAction(String(parameters.command), parameters.params)
  })
}

function openPanel(): void {
  if (panelOpen) return
  panelOpen = true
  figma.showUI(__html__, { ...UI_SIZE, themeColors: true })
  setPanelUp(true)
}

/** A panel command run from quick actions: the same handler a click reaches, then a toast. */
async function runQuickAction(command: string, raw: unknown): Promise<void> {
  const known = UI_COMMANDS.find((one) => one.name === command)
  await nativeLocale.read(figma.clientStorage)
  const parsed = parseQuickParams(raw)
  if (!known || known.access === 'deny') {
    figma.notify(
      nativeLocale.russian
        ? `Нет команды ${command}`
        : `No command ${command}`, { error: true })
    return
  }
  if ('problem' in parsed) {
    figma.notify(quickProblem(parsed.problem), { error: true })
    return
  }
  recordEvent({ kind: 'QUICK_ACTION', data: { command, params: parsed.params } })
  await handleUiMessage({ ...parsed.params, type: command } as PluginMessage)
}

const EXPORT_OPTIONS_KEY = 'allcrewChannel.v1.exportOptions'
const USER_PRESETS_KEY = 'allcrewChannel.v1.userPresets'
const PALETTE_SETTINGS_KEY = 'allcrewChannel.v1.paletteSettings'
const UPDATE_PREFERENCES_KEY = 'allcrewChannel.v1.updatePreferences'
const UI_SIZE_KEY = 'allcrewChannel.v1.uiSize'
let uiSizePersistTimer = 0

function persistUiSizeLater(size: { width: number; height: number }): void {
  clearTimeout(uiSizePersistTimer)
  uiSizePersistTimer = setTimeout(() => {
    uiSizePersistTimer = 0
    void figma.clientStorage.setAsync(UI_SIZE_KEY, size)
  }, 400)
}

/**
 * Agent gates are remembered per file, so reopening the plugin — or Figma reloading it after an
 * update — does not mean switching the listener on and granting writes again.
 *
 * The key is `figma.fileKey` when Figma hands one out (private organization plugins). Development
 * and public plugins get none, and a file name is not an identity: two unrelated files named
 * "Untitled" must never inherit each other's read or write grant. So the first grant in such a
 * file stamps the document itself with a random id (plugin data on the root, invisible to the
 * designer) and the grant is stored under that. It travels with the file, survives a rename, and
 * is never written into a file nobody granted anything in. A duplicate of the file carries the
 * stamp and so the grant — a copy made by someone who could already open the original.
 */
const GATES_KEY = 'allcrewChannel.v1.agentGates'
const FILE_ID_KEY = 'allcrewChannel.fileId'

/** The id this plugin stamped into the document, or '' when there is none or it cannot be read. */
function stampedFileId(): string {
  try {
    return figma.root.getPluginData(FILE_ID_KEY)
  } catch {
    return ''
  }
}

/**
 * The stable key this file's grants are written under: the file key when Figma gives one — no
 * stamp is written then — and otherwise the stamp, made on the first grant when `create` is on.
 * Null when neither exists: in a runtime that will not let the document be stamped (Dev Mode
 * refusing a write), consent lasts for this session only.
 */
function fileIdentity(create: boolean): string | null {
  if (figma.fileKey) return figma.fileKey
  const stamped = stampedFileId()
  if (stamped) return stamped
  if (!create) return null
  try {
    const id = `local:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
    figma.root.setPluginData(FILE_ID_KEY, id)
    return id
  } catch {
    return null
  }
}

async function gatesFor(): Promise<StoredGates> {
  try {
    const stored = await figma.clientStorage.getAsync(GATES_KEY)
    // The file key first; then the stamp, which is where a grant given while the plugin ran as a
    // development build — before Figma handed out a key — was left.
    for (const key of [figma.fileKey, stampedFileId()]) {
      const gates = storedGatesFor(stored, key)
      if (gates.read || gates.write) return gates
    }
  } catch {
    /* closed, below */
  }
  return { read: false, write: false }
}

/** Cheap counts of what this file already holds, sent with the agent handshake. Only calls that
 * need no page loading: a soft hint for ordering the agent's tool list, never a filter, so a
 * count that cannot be read is left out rather than guessed. Components are not counted — that
 * takes loading every page of a dynamic-page document. */
async function agentFileContents(): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const count = async (key: string, read: () => Promise<readonly unknown[]>) => {
    try {
      out[key] = (await read()).length
    } catch {
      /* this editor has no such API — no hint */
    }
  }
  await count('variables', () => figma.variables.getLocalVariablesAsync())
  await count('collections', () => figma.variables.getLocalVariableCollectionsAsync())
  await count('paintStyles', () => figma.getLocalPaintStylesAsync())
  await count('textStyles', () => figma.getLocalTextStylesAsync())
  return out
}

async function rememberGates(gates: StoredGates): Promise<void> {
  // Stamped only to remember a grant: closing the gates in an unstamped file writes nothing.
  const id = fileIdentity(gates.read || gates.write)
  if (!id) return
  try {
    const next = withStoredGates(await figma.clientStorage.getAsync(GATES_KEY), id, figma.root.name, gates)
    // Moved onto the file key once there is one, so a grant has one home and a revoke reaches it.
    const stamped = stampedFileId()
    if (stamped && stamped !== id) delete next[stamped]
    await figma.clientStorage.setAsync(GATES_KEY, next)
  } catch {
    /* a listener that works but forgets is better than one that fails to open */
  }
}

const isRelaunch = figma.command === 'reexport'

/** Buzz can replace the UI iframe without restarting this sandbox (sidebar ↔ modal).
 * Read the current settings for each mounted panel, not once per plugin run. */
async function initializePanel(): Promise<void> {
  const [storedOptions, storedPresets, storedPalette, storedUpdates, storedUiSize] = await Promise.all([
    figma.clientStorage.getAsync(EXPORT_OPTIONS_KEY),
    figma.clientStorage.getAsync(USER_PRESETS_KEY),
    figma.clientStorage.getAsync(PALETTE_SETTINGS_KEY),
    figma.clientStorage.getAsync(UPDATE_PREFERENCES_KEY),
    figma.clientStorage.getAsync(UI_SIZE_KEY),
  ])
  if (figma.mode !== 'codegen') {
    const uiSize = clampUiSize(storedUiSize)
    figma.ui.resize(uiSize.width, uiSize.height)
    postToUi({ type: 'UI_SIZE', ...uiSize, bounds: UI_BOUNDS })
  }
  // The panel size is visible immediately; module discovery may take longer and must not delay it.
  await loadUserModules()
  // The bridge URL and secret are setup and worth persisting; so is the answer a designer has
  // already given about this file. Re-asking on every open does not strengthen consent — it
  // trains the reflex to click through it — and the switches stay in the panel either way.
  const options = withFileDocs(applyFileTokenConfig(normalizeExportOptions(storedOptions), readFileTokenConfig()))
  const remembered = await gatesFor()
  // Writes cannot outlive reads, the same rule the panel enforces, applied to what was stored
  // in case the two ever drift apart.
  options.agent = { ...options.agent, read: remembered.read, write: remembered.read && remembered.write }
  postToUi({
    type: 'EXPORT_OPTIONS',
    options,
    presets: EXPORT_PRESETS,
    userPresets: normalizeUserPresets(storedPresets),
    // What the FILE decides for everyone (docs settings, its guidelines) — the panel locks those switches.
    filePins: filePins(figma.root as unknown as SharedDataHost),
    // Dev Mode's code view loads the panel hidden, for the agent channel alone.
    ...(figma.mode === 'codegen' ? { headless: true } : {}),
  })
  await handleUiMessage({ type: 'MODULES_LIST' })
  await handleUiMessage({ type: 'MODULE_SCHEMA' })
  postToUi({ type: 'UPDATE_PREFERENCES', preferences: normalizeUpdatePreferences(storedUpdates) })
  const paletteSettings = normalizePaletteSettings(storedPalette)
  postToUi({
    type: 'PALETTE_PREVIEW',
    palette: generatePalette(paletteSettings),
    settings: paletteSettings,
  })
}


function postSelectionToUi(): void {
  // Selection changes during quick-action query mode arrive before there is a panel to tell.
  if (!panelOpen) return
  /* A selected node can vanish under the selection - swapped, detached or deleted by an op - and
   * Figma then throws from the selection getter itself ("in get_selection: the node ... does not
   * exist"). This runs on every selectionchange, so an uncaught throw here is a crash on a click;
   * the panel simply keeps its last selection until the next change. */
  let node: SceneNode
  let top: SceneNode | null
  try {
    const selection = figma.currentPage.selection
    if (selection.length === 0) return
    node = selection[0]
    top = topLevelAncestorOrNull(node)
  } catch {
    return
  }
  if (!top) return
  postToUi({
    type: 'SELECTION_CHANGED',
    nodeId: node.id,
    isText: node.type === 'TEXT',
    topLevelFrameId: top.type === 'FRAME' ? top.id : null,
  })
}

if (figma.mode !== 'textreview') figma.on('selectionchange', postSelectionToUi)

/**
 * Which variables a node's fields follow, as one line.
 *
 * Paints are left out: `fill` and `stroke` already report `var:<name>` themselves, and repeating
 * them here would say the same thing twice in a reply that is read by eye.
 */
async function describeBindings(value: unknown): Promise<{ bind?: Record<string, string> }> {
  if (typeof value !== 'object' || value === null) return {}
  // `{ field: "variable name" }` — the shape `bind` takes on the way in. It used to render as
  // `"itemSpacing=var:spacing/medium · paddingLeft=var:size/large"`, which reads well and could
  // not be sent: the round trip lost every spacing binding on the node and the copy came out a
  // hundred pixels taller. The first thing the instrument found was this.
  const bound: Record<string, string> = {}
  for (const [field, alias] of Object.entries(value as Record<string, unknown>)) {
    if (['fills', 'strokes', 'effects', 'componentProperties'].includes(field)) continue
    // A text field is bound per range, so Figma keeps a list even when the whole layer follows
    // one variable — and reading only the single form left a binding that had plainly worked
    // reported as absent. Only the first is named here: `bind` sets one variable per field, and
    // the rest belong to the runs.
    const aliases = Array.isArray(alias) ? alias : [alias]
    for (const one of aliases as Array<{ id?: string }>) {
      const id = one?.id
      if (!id || field in bound) continue
      const variable = await figma.variables.getVariableByIdAsync(id).catch(() => null)
      // So the write of this same name finds it without asking every library — see `values.ts`.
      if (variable) rememberVariable(variable)
      bound[field] = variable?.name ?? id
    }
  }
  return Object.keys(bound).length > 0 ? { bind: bound } : {}
}

/**
 * Paints and effects for a style, built by the vocabulary rather than by a second parser.
 *
 * `applyProps` knows how to turn `{ gradient }` or `{ shadow: 'drop' }` into what Figma wants,
 * and it needs a node to do it on. So a rectangle is made, written to, read back and removed —
 * cheaper than a duplicate of that logic, and it cannot drift from it.
 */
async function applyToScratch(
  spec: unknown,
  as: 'paints' | 'effects' | 'grid'
): Promise<{ fills: Paint[]; effects: Effect[]; grids: LayoutGrid[] }> {
  const plan = planProps(
    as === 'paints' ? { fill: spec } : as === 'effects' ? { effects: spec } : { grid: spec },
    as
  )
  if (plan.problems.length > 0) throw new Error(plan.problems.join(' · '))

  // A frame rather than a rectangle when grids are wanted: only a frame has layoutGrids.
  const scratch = as === 'grid' ? figma.createFrame() : figma.createRectangle()
  try {
    const report = await applyProps(scratch, plan.steps, false)
    const failed = report.applied.filter((one) => one.error)
    if (failed.length > 0) throw new Error(failed.map((one) => `${one.property}: ${one.error}`).join(' · '))
    return {
      fills: scratch.fills as Paint[],
      effects: scratch.effects as Effect[],
      grids: (scratch as unknown as { layoutGrids?: LayoutGrid[] }).layoutGrids ?? [],
    }
  } finally {
    scratch.remove()
  }
}

/** A component's own property definitions, or nothing — a variant child throws rather than
 * answering, and that must not take the whole command down. */
function definitionsOf(node: ComponentNode | ComponentSetNode): ComponentPropertyDefinitions {
  try {
    return node.componentPropertyDefinitions ?? {}
  } catch {
    return {}
  }
}

/** The one-line form the catalogue prints, for a node in hand. */
/**
 * A property's full name — `Label#15591:37` — from whatever the caller wrote.
 *
 * Every read hands back the human half, and `edit` and `remove` passed that half straight to
 * Figma, which answered "Can only set variant property on a component set" and "Invalid component
 * property name" — messages about something else entirely. `bind` had always resolved the name;
 * the other two verbs simply did not.
 */
function propertyKey(owner: ComponentNode | ComponentSetNode, asked: string): string | null {
  const keys = Object.keys(definitionsOf(owner))
  return (
    keys.find((key) => key === asked) ??
    keys.find((key) => humanPropertyName(key) === asked) ??
    keys.find((key) => humanPropertyName(key).toLowerCase() === asked.toLowerCase()) ??
    null
  )
}

const noSuchProperty = (owner: ComponentNode | ComponentSetNode, asked: string): string => {
  const available = Object.keys(definitionsOf(owner)).map(humanPropertyName).join(', ')
  return `"${asked}" is not a property of ${owner.name} — it has: ${available || '(none)'}`
}

/** What an INSTANCE_SWAP may be swapped for: a set is offered whole, a lone component on its own. */
async function preferredValues(refs: readonly string[]): Promise<InstanceSwapPreferredValue[]> {
  const values: InstanceSwapPreferredValue[] = []
  for (const ref of refs) {
    const component = await componentFor(ref)
    const parent = component.parent
    values.push(
      parent?.type === 'COMPONENT_SET'
        ? { type: 'COMPONENT_SET', key: (parent as ComponentSetNode).key }
        : { type: 'COMPONENT', key: component.key }
    )
  }
  return values
}

function describeProperties(node: ComponentNode | ComponentSetNode): string {
  return describePropertyDefinitions(definitionsOf(node) as Record<string, { type: string; variantOptions?: readonly string[]; defaultValue?: unknown }>)
}

const MEASUREMENT_SIDES = ['TOP', 'RIGHT', 'BOTTOM', 'LEFT']

/** A measurement in the words MEASURE_SET takes, so a reading can be sent back as a drawing. */
function describeMeasurement(one: Measurement): Record<string, unknown> {
  const end = (point: { node: SceneNode; side: string }) => ({ node: point.node.id, name: point.node.name, side: point.side })
  return {
    id: one.id,
    from: end(one.start),
    to: end(one.end),
    // `{ type: 'INNER', relative }` and `{ type: 'OUTER', fixed }` are two shapes for one idea;
    // one key each says which without anyone reading a type tag.
    offset: one.offset.type === 'INNER' ? { inner: one.offset.relative } : { outer: one.offset.fixed },
    ...(one.freeText ? { text: one.freeText } : {}),
  }
}

interface MeasurementPlan {
  add: Array<{
    from: { node: string; side: MeasurementSide }
    to: { node: string; side: MeasurementSide }
    text?: string
    offset?: MeasurementOffset
  }>
  edit: Array<{ id: string; text?: string; offset?: MeasurementOffset }>
  remove: string[]
  problems: string[]
}

function planMeasurements(msg: { add?: unknown; edit?: unknown; remove?: unknown }): MeasurementPlan {
  const plan: MeasurementPlan = { add: [], edit: [], remove: [], problems: [] }
  const list = (value: unknown, where: string): unknown[] => {
    if (value === undefined) return []
    if (!Array.isArray(value)) {
      plan.problems.push(`${where} must be an array`)
      return []
    }
    return value
  }

  const endpoint = (value: unknown, where: string): { node: string; side: MeasurementSide } | null => {
    const one = value as { node?: unknown; side?: unknown }
    if (typeof one?.node !== 'string') {
      plan.problems.push(`${where} must be { node, side }`)
      return null
    }
    const side = typeof one.side === 'string' ? one.side.trim().toUpperCase() : ''
    if (!MEASUREMENT_SIDES.includes(side)) {
      plan.problems.push(`${where}.side must be one of: ${MEASUREMENT_SIDES.join(', ')}`)
      return null
    }
    return { node: one.node, side: side as MeasurementSide }
  }

  const offsetOf = (value: unknown, where: string): MeasurementOffset | undefined => {
    if (value === undefined) return undefined
    const one = value as { inner?: unknown; outer?: unknown }
    if (typeof one?.inner === 'number') return { type: 'INNER', relative: one.inner }
    if (typeof one?.outer === 'number') return { type: 'OUTER', fixed: one.outer }
    plan.problems.push(`${where}.offset must be { inner: 0..1 } or { outer: <pixels> }`)
    return undefined
  }

  for (const [index, entry] of list(msg.add, 'add').entries()) {
    const one = entry as { from?: unknown; to?: unknown; text?: unknown; offset?: unknown }
    const from = endpoint(one?.from, `add[${index}].from`)
    const to = endpoint(one?.to, `add[${index}].to`)
    const offset = offsetOf(one?.offset, `add[${index}]`)
    if (from && to) {
      plan.add.push({ from, to, ...(offset ? { offset } : {}), ...(typeof one.text === 'string' ? { text: one.text } : {}) })
    }
  }

  for (const [index, entry] of list(msg.edit, 'edit').entries()) {
    const one = entry as { id?: unknown; text?: unknown; offset?: unknown }
    if (typeof one?.id !== 'string') {
      plan.problems.push(`edit[${index}].id must name a measurement`)
      continue
    }
    const offset = offsetOf(one.offset, `edit[${index}]`)
    if (offset === undefined && typeof one.text !== 'string') {
      plan.problems.push(`edit[${index}] changes nothing — give a text or an offset`)
      continue
    }
    plan.edit.push({ id: one.id, ...(offset ? { offset } : {}), ...(typeof one.text === 'string' ? { text: one.text } : {}) })
  }

  for (const [index, entry] of list(msg.remove, 'remove').entries()) {
    if (typeof entry !== 'string' || entry.trim() === '') plan.problems.push(`remove[${index}] must be a measurement id`)
    else plan.remove.push(entry.trim())
  }

  if (plan.add.length + plan.edit.length + plan.remove.length === 0 && plan.problems.length === 0) {
    plan.problems.push('nothing to do — give add, edit or remove')
  }
  return plan
}

/**
 * An annotation as it reads: the category by NAME, which is also what ANNOTATE takes, so the
 * reading can be sent back. Figma stores `"8947:0"`, which is sendable and says nothing.
 */
const ANNOTATION_COLOURS: readonly string[] = ['yellow', 'orange', 'red', 'pink', 'violet', 'blue', 'teal', 'green']

function describeCategory(category: AnnotationCategory) {
  return { id: category.id, label: category.label, color: category.color, ...(category.isPreset ? { preset: true } : {}) }
}

async function describeAnnotations(notes: ReadonlyArray<Annotation>): Promise<Array<Record<string, unknown>>> {
  if (notes.length === 0) return []
  const categories = await figma.annotations.getAnnotationCategoriesAsync().catch(() => [])
  const named = new Map(categories.map((one) => [one.id, one.label]))
  return notes.map((note) => ({
    ...(note.labelMarkdown ? { label: note.labelMarkdown } : {}),
    ...(note.categoryId ? { category: named.get(note.categoryId) ?? note.categoryId } : {}),
    ...(note.properties?.length ? { properties: note.properties.map((entry) => entry.type) } : {}),
  }))
}


const GROUPINGS = ['group', 'ungroup', 'union', 'subtract', 'intersect', 'exclude', 'flatten', 'outline', 'repeat', 'detach']

const EXPORT_FORMATS = ['PNG', 'JPG', 'SVG', 'PDF', 'MP4', 'GIF', 'WEBM']

/**
 * The last render that was too large for one reply, kept so its parts can be fetched without
 * rendering again — a 16 s 1080×1920 video takes Figma tens of seconds, and three parts of it
 * should cost one render, not three. Keyed by the node and every setting that shapes the bytes.
 */
let partedExport: { key: string; bytes: Uint8Array; at: number } | null = null

/** The three that render time rather than a moment: a frame's animation, not its appearance. */
const VIDEO_FORMATS = ['MP4', 'GIF', 'WEBM']

/** Video export takes a scale from a fixed set rather than any number. */
const VIDEO_SCALES = [0.5, 0.75, 1, 1.5, 2, 3, 4]

const VIDEO_FPS: Readonly<Record<string, number[]>> = {
  MP4: [12, 24, 30, 60],
  WEBM: [12, 24, 30, 60],
  GIF: [8, 12, 15, 24, 30],
}

const EXPORT_MIME: Readonly<Record<string, string>> = {
  PNG: 'image/png',
  JPG: 'image/jpeg',
  PDF: 'application/pdf',
  SVG: 'image/svg+xml',
  MP4: 'video/mp4',
  GIF: 'image/gif',
  WEBM: 'video/webm',
}

/** Raw bytes that safely fit after base64 growth and response-envelope overhead. */
const EXPORT_BUDGET = MAX_REPLY_RAW_BYTES

/** A file name from a layer name, kept unique within one call — two layers may share a name, and
 * the second must not overwrite the first on the way out. */
function exportName(layer: string, extension: string, taken: Set<string>): string {
  const stem = slugify(layer, 'node')
  let candidate = `${stem}.${extension}`
  for (let n = 2; taken.has(candidate); n++) candidate = `${stem}-${n}.${extension}`
  taken.add(candidate)
  return candidate
}

/**
 * What an ancestor's "Clip content" leaves of a node, before anyone renders it.
 *
 * A node parked below the bottom of a clipping frame renders as NOTHING, and `exportAsync` answers
 * that with a valid 1x1 PNG rather than an error — 149 bytes that every consumer downstream treats
 * as a picture. Observed live on this file's mobile frames: `Main_container` at y=116 inside a
 * 812-tall frame exports 188x348 (the 696 visible pixels at scale 0.5) and every section below it
 * exports 1x1, so a whole mobile fidelity pass compared nothing against nothing.
 *
 * `absoluteRenderBounds` is Figma's own answer to "what of this actually draws": null when the
 * node renders nothing at all, and the clipped rectangle when an ancestor cuts it.
 */
function clippedBy(node: SceneNode): { by: string; visible: number; own: number } | null {
  // A StickyNode has neither field in the typings, and a node type that never clips is not a
  // question worth asking — read both defensively rather than narrowing to a union of every
  // exportable type Figma ships.
  const geometry = node as unknown as {
    absoluteBoundingBox?: Rect | null
    absoluteRenderBounds?: Rect | null
  }
  const box = geometry.absoluteBoundingBox
  if (!box || box.height === 0) return null
  const rendered = geometry.absoluteRenderBounds
  const visible = rendered ? rendered.height : 0
  // Effects (a shadow, a blur) make the render bounds LARGER, which is not clipping; only a
  // materially smaller box is. 2% of slack absorbs Figma's own rounding.
  if (visible >= box.height * 0.98) return null

  let parent: BaseNode | null = node.parent
  while (parent) {
    if ('clipsContent' in parent && (parent as FrameNode).clipsContent) {
      return { by: `${parent.name} (${parent.id})`, visible, own: box.height }
    }
    parent = parent.parent
  }
  return { by: 'an ancestor', visible, own: box.height }
}

/** How far a copy is stepped aside from what it was copied from, when nobody said where to put
 * it. Wide enough that two screens do not touch, and the same 64 the copy op has always used. */
const CLONE_GAP = 64

/* ------------------------------------------------------------------ canvas reads */

/**
 * A node as a caller can act on it: the ids and names to aim at, and — asked for — the same
 * property vocabulary `NODE_SET` accepts, so a read can be edited and sent back.
 */
/**
 * What an INSTANCE_SWAP is pointing at. The stored value is an id or a published key — the thing
 * to send back, and unreadable on its own — so the name goes in front of it and both survive.
 */
async function describeSwap(value: string): Promise<string> {
  const node = await figma.getNodeByIdAsync(value).catch(() => null)
  return node && 'name' in node ? `${node.name} (${value})` : value
}

/** A property a run can override reads back as a symbol; that is an answer, not a value. */
const plain = <T,>(value: T | typeof figma.mixed): T | 'mixed' => (value === figma.mixed ? 'mixed' : (value as T))

/** `{ value: 150, unit: 'PERCENT' }` is how Figma stores leading and tracking, not how it reads. */
function textMeasure(value: unknown): string {
  if (typeof value !== 'object' || value === null || !('unit' in value)) return 'mixed'
  const { unit, value: amount } = value as { unit: string; value?: number }
  if (unit === 'AUTO') return 'auto'
  const size = Math.round((amount ?? 0) * 100) / 100
  return unit === 'PERCENT' ? `${size}%` : `${size}px`
}

/**
 * A GRID frame's own half of `layout`, in the words the write takes back. A grid has two gaps and
 * a size per track, and a read that printed only the counts made every copy of a 1fr/240px grid
 * come back as equal tracks with the flow gap — which is a different layout that looks similar.
 */
function readGridLayout(bag: Record<string, unknown>): Record<string, unknown> {
  const tracks = (value: unknown) =>
    Array.isArray(value) ? value.map((one) => formatGridTrack(one as { type: string; value?: number })) : undefined
  const rowSizes = tracks(bag.gridRowSizes)
  const columnSizes = tracks(bag.gridColumnSizes)
  return {
    rows: bag.gridRowCount,
    columns: bag.gridColumnCount,
    autoTracks: bag.gridAutoTracks,
    ...(typeof bag.gridRowGap === 'number' ? { rowGap: Math.round(bag.gridRowGap * 100) / 100 } : {}),
    ...(typeof bag.gridColumnGap === 'number' ? { columnGap: Math.round(bag.gridColumnGap * 100) / 100 } : {}),
    ...(rowSizes ? { rowSizes } : {}),
    ...(columnSizes ? { columnSizes } : {}),
    ...(typeof bag.gridItemsPositioning === 'string' ? { positioning: bag.gridItemsPositioning } : {}),
  }
}

/** A variable's name for a read, or null — never a throw, because a read must not fail over a name. */
const variableNameOf = async (id: string): Promise<string | null> => {
  const variable = await figma.variables.getVariableByIdAsync(id).catch(() => null)
  if (variable) rememberVariable(variable)
  return variable?.name ?? null
}

/** Every image hash a spec's paints name, through its children. A read spells a picture as
 * `{ image: { hash } }` (paint-reader); the one-line `image:<hash> FILL` is taken too. */
function imageHashesIn(spec: CreateSpec): string[] {
  const found: string[] = []
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      const picture = /^image:(\S+)\s/.exec(value)
      if (picture && picture[1] !== '?') found.push(picture[1])
    } else if (Array.isArray(value)) value.forEach(visit)
    else if (value && typeof value === 'object') {
      const image = (value as { image?: { hash?: unknown } }).image
      if (image && typeof image.hash === 'string') found.push(image.hash)
      Object.values(value).forEach(visit)
    }
  }
  visit(spec)
  return [...new Set(found)]
}

/** The spec with every picture re-pointed through `resolve` — a hash this file has, or bytes. A
 * picture `resolve` cannot answer is taken out of its paint list rather than left to fail. */
function withImages(spec: CreateSpec, resolve: (hash: string) => { hash: string } | { bytes: string } | null): CreateSpec {
  const paint = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const picture = /^image:(\S+)\s+(FILL|FIT|CROP|TILE)$/.exec(value.trim())
      if (!picture) return value
      const image = resolve(picture[1])
      return image ? { image, scaleMode: picture[2] } : undefined
    }
    if (Array.isArray(value)) {
      const kept = value.map(paint).filter((one) => one !== undefined)
      return kept.length === 0 && value.length > 0 ? undefined : kept
    }
    if (value && typeof value === 'object') {
      const entry = value as { image?: { hash?: unknown } }
      if (!entry.image || typeof entry.image.hash !== 'string') return value
      const image = resolve(entry.image.hash)
      return image ? { ...(value as Record<string, unknown>), image } : undefined
    }
    return value
  }
  const props = { ...(spec.props ?? {}) } as Record<string, unknown>
  for (const key of ['fill', 'stroke']) if (key in props) props[key] = paint(props[key]) ?? null
  return {
    ...spec,
    props,
    ...(Array.isArray(spec.children) ? { children: spec.children.map((child) => withImages(child, resolve)) } : {}),
  } as CreateSpec
}

/** Library component keys a spec makes instances of, through its children. */
function instanceKeysIn(spec: CreateSpec): string[] {
  const keys: string[] = []
  const visit = (one: CreateSpec) => {
    if (one.kind === 'instance' && typeof one.of === 'string' && /^[0-9a-f]{40}$/.test(one.of)) keys.push(one.of)
    for (const child of (Array.isArray(one.children) ? one.children : []) as CreateSpec[]) visit(child)
  }
  visit(spec)
  return [...new Set(keys)]
}

/** The spec without the instances whose component `why` says is not here — each one named. */
function withoutInstances(spec: CreateSpec, why: (key: string) => string | null, out: Array<{ name: string; key: string; why: string }>): CreateSpec {
  const keep = (one: CreateSpec): boolean => {
    if (one.kind !== 'instance' || typeof one.of !== 'string') return true
    const reason = why(one.of)
    if (reason === null) return true
    out.push({ name: String((one.props as Record<string, unknown> | undefined)?.name ?? one.of), key: one.of, why: reason })
    return false
  }
  const walk = (one: CreateSpec): CreateSpec =>
    Array.isArray(one.children) ? ({ ...one, children: (one.children as CreateSpec[]).filter(keep).map(walk) } as CreateSpec) : one
  return walk(spec)
}

/** A reading with picture hashes blanked: a picture carried as bytes gets a new hash, and that is
 * not a difference anyone looking at the two would see. */
function imagesBlind(props: Record<string, unknown>): Record<string, unknown> {
  const blank = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(/image:\S+/g, 'image:#')
    if (Array.isArray(value)) return value.map(blank)
    if (value && typeof value === 'object') {
      const entry = value as { image?: { hash?: unknown } }
      if (entry.image && typeof entry.image.hash === 'string') return { ...(value as Record<string, unknown>), image: { hash: '#' } }
    }
    return value
  }
  return Object.fromEntries(Object.entries(props).map(([key, value]) => [key, blank(value)]))
}

/**
 * Where a portable read is right now — the layer and the step. A library call that never answers
 * wedges every later read of names in the session, and from outside that looks like silence; this
 * is what TRANSFER_STATUS hands back while the read is stuck, so the stuck step has a name.
 */
let specTrace: { command: string; startedAt: number; node?: string; step?: string; at?: number } | null = null

function traceSpec(step: string, node?: string): void {
  if (specTrace) specTrace = { ...specTrace, step, node, at: Date.now() }
}

/** An await with a ceiling. The call it guards may never settle — the promise is left behind and
 * the read moves on, reporting the step as unfinished instead of hanging the whole command. */
async function withCeiling<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)}s`)), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** What becomes of an instance in a spec: made from a component (`of` — an id here, a library
 * key in another file), rebuilt as a plain frame from what it shows (`detach`), or left out. */
type InstancePlan = { of: string } | { detach: true; why: string } | null

/**
 * A node and its children as the spec NODE_CREATE takes — the reading, and nothing but the
 * reading. Shared by the round trip (same file) and the transfer (another file); they differ only
 * in what an instance turns into. Anything the planner will not take is recorded in `dropped` /
 * `notValues` on the way past rather than quietly left out; `detached` names the instances that
 * came across as frames.
 */
async function readSpecTree(
  original: SceneNode,
  depth: number,
  dropped: RoundTripFinding[],
  notValues: string[],
  planInstance: (instance: InstanceNode) => Promise<InstancePlan>,
  detached: string[] = []
): Promise<{ spec: CreateSpec | null }> {
  const build = async (one: SceneNode, level: number, placedByParent = true): Promise<CreateSpec | null> => {
    traceSpec('reading the layer', `${one.name} (${one.id})`)
    let reading: Record<string, unknown>
    try {
      reading = specTrace ? await withCeiling(describeNode(one, true), 30_000, `reading ${one.name}`) : await describeNode(one, true)
    } catch (error) {
      dropped.push({ property: `${one.name}`, why: String((error as Error)?.message || error) })
      return null
    }
    let asFrame = false
    let of: string | null = null
    if (one.type === 'INSTANCE') {
      const plan = await planInstance(one as InstanceNode)
      if (plan && 'of' in plan) of = plan.of
      else if (plan && 'detach' in plan) {
        asFrame = true
        detached.push(`${one.name}: ${plan.why}`)
      }
    }
    const kids: CreateSpec[] = []
    // Not into an instance that is made from its component: what is inside it belongs to the
    // component, and sending it again would build everything twice. A detached one IS its children.
    // Nor into a FigJam table: its cells are not layers, and `table` already carries them.
    if (level > 0 && 'children' in one && (one.type !== 'INSTANCE' || asFrame) && String(one.type) !== 'TABLE') {
      const laysOut = 'layoutMode' in one && (one as FrameNode).layoutMode !== 'NONE'
      for (const child of (one as SceneNode & ChildrenMixin).children) {
        const absolute = 'layoutPositioning' in child && (child as FrameNode).layoutPositioning === 'ABSOLUTE'
        const made = await build(child, level - 1, laysOut && !absolute)
        if (made) kids.push(made)
      }
    }
    const built = specFrom(asFrame ? { ...reading, type: 'FRAME' } : reading, kids, of)
    if (!built) {
      dropped.push({
        property: `${one.name}`,
        // A code layer is a Figma Make project on the canvas: the Plugin API can see it and
        // not build one; its source is read, and a new one made, through Figma's own MCP.
        why: String(one.type) === 'CODE_INSTANCE'
          ? 'a code layer is made from a project through Figma\'s MCP (send_code_to_figma), not by NODE_CREATE'
          : `a ${one.type} cannot be made by NODE_CREATE`,
      })
      return null
    }
    for (const entry of built.dropped) dropped.push({ ...entry, property: `${one.name}.${entry.property}` })
    for (const key of built.notValues) notValues.push(`${one.name}.${key}`)
    // Position is the parent's business only when the parent lays its children out. In a free
    // frame the coordinates ARE the layout: without them every child of a copied card piled up
    // at its top-left corner.
    if (!placedByParent) {
      built.spec.props = { ...(built.spec.props ?? {}), x: Math.round(one.x * 100) / 100, y: Math.round(one.y * 100) / 100 }
    }
    return built.spec
  }
  return { spec: await build(original, depth) }
}

/**
 * The step a node read is on, so a read that never comes back can say where it stopped.
 *
 * Some Figma calls never settle in some sessions (a library lookup that wedges, a server-backed
 * read while the app is offline), and from outside that is only silence — 150 s of it, with the
 * session's queue held. NODE_QUERY caps each node and names the step it was waiting on.
 */
let readTrace: { node: string; step: string; at: number } | null = null

async function traced<T>(node: SceneNode, step: string, work: () => Promise<T>): Promise<T> {
  readTrace = { node: `${node.name} (${node.id})`, step, at: Date.now() }
  return work()
}

/**
 * A node's Dev Mode links, or null when Figma will not say.
 *
 * Links live on Figma's servers, and when the app has lost its connection the call never settles
 * (seen live upstream: every NODE_QUERY with props hung 150 s on this one step). So it gets five
 * seconds, and a miss turns it off for a minute — one stalled lookup per read, not one per node
 * of a hundred-node query.
 */
let devLinksDownUntil = 0
let devLinksRefusedUntil = 0

async function devLinksOf(node: SceneNode): Promise<DevResourceWithNodeId[] | string> {
  if (Date.now() < devLinksRefusedUntil) return []
  if (Date.now() < devLinksDownUntil) return 'Figma did not answer a moment ago, so they are not asked again for a minute'
  try {
    return await withCeiling(node.getDevResourcesAsync(), 5_000, 'Dev Mode links')
  } catch (error) {
    const message = String((error as Error)?.message || error)
    if (/did not answer/.test(message)) {
      devLinksDownUntil = Date.now() + 60_000
      return 'Figma did not answer within 5 s'
    }
    // A refusal is not silence and not a gap in the read: the file's links are not this
    // session's to see (live: a 403 on related_links for every node of a file without Dev Mode
    // access). There are none to show, and asking again per node only repeats the XHR.
    devLinksRefusedUntil = Date.now() + 10 * 60_000
    return []
  }
}

/** A node read with a ceiling: what it could not finish is named, not waited on forever. */
async function describeNodeCapped(node: SceneNode, withProps: boolean, ms = 30_000): Promise<Record<string, unknown>> {
  if (!withProps) return describeNode(node, false)
  try {
    return await withCeiling(describeNode(node, true), ms, `reading ${node.name}`)
  } catch (error) {
    const stuck = readTrace ? `${readTrace.step} of ${readTrace.node}` : 'an unknown step'
    return { ...(await describeNode(node, false)), unreadable: `${String((error as Error)?.message || error)} — stuck on ${stuck}` }
  }
}

/**
 * The rest of what a layer IS, beyond paints and layout — each said only when it departs from
 * Figma's default, so an ordinary rectangle still reads in a few lines. Every word here is one
 * `NODE_SET` takes back.
 */
async function readShape(node: SceneNode, props: Record<string, unknown>): Promise<void> {
  const bag = node as unknown as Record<string, unknown>
  const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places
  // A turn is the rotation; anything else the matrix holds — a mirror, a skew — only the matrix can say.
  const matrix = bag.relativeTransform as Transform | undefined
  if (matrix) {
    const [[a, b], [c, d]] = matrix
    const turned = Math.abs(a - d) < 1e-6 && Math.abs(b + c) < 1e-6 && Math.abs(a * a + c * c - 1) < 1e-6
    if (!turned) props.transform = matrix.map((row) => row.map((value) => round(value, 6)))
    else if (typeof bag.rotation === 'number' && Math.abs(bag.rotation) > 0.001) props.rotation = round(bag.rotation)
  }
  if (bag.isMask === true) {
    props.isMask = true
    if (bag.maskType !== 'ALPHA') props.maskType = bag.maskType
  }
  if (typeof bag.cornerSmoothing === 'number' && bag.cornerSmoothing > 0) props.cornerSmoothing = round(bag.cornerSmoothing)
  if (
    typeof bag.strokeMiterLimit === 'number' &&
    Array.isArray(bag.strokes) &&
    bag.strokes.length > 0 &&
    Math.abs(bag.strokeMiterLimit - 4) > 0.001
  ) {
    props.strokeMiterLimit = round(bag.strokeMiterLimit)
  }
  if (node.type === 'STAR' || node.type === 'POLYGON') props.pointCount = bag.pointCount
  if (node.type === 'STAR') props.innerRadius = round(bag.innerRadius as number)
  if (node.type === 'ELLIPSE') {
    const arc = readArc(bag.arcData as ArcData)
    if (arc) props.arc = arc
  }
  if (node.type === 'BOOLEAN_OPERATION') props.booleanOperation = bag.booleanOperation
  if (node.type === 'VECTOR' && typeof bag.handleMirroring === 'string' && bag.handleMirroring !== 'NONE') {
    props.handleMirroring = bag.handleMirroring
  }
  if (bag.targetAspectRatio) props.aspectLock = true
  if (node.type === 'INSTANCE') {
    if (typeof bag.scaleFactor === 'number' && Math.abs(bag.scaleFactor - 1) > 0.0001) props.scaleFactor = Math.round(bag.scaleFactor * 1000) / 1000
    // The nested instances whose properties this one offers at its own level — what a designer
    // sees listed under the instance's properties without opening it.
    const exposed = (bag.exposedInstances as InstanceNode[] | undefined) ?? []
    if (exposed.length > 0) props.exposedInstances = exposed.map((one) => ({ id: one.id, name: one.name }))
  }
  // Figma's own judgement that the layer is an asset — an icon, an illustration — the thing an
  // export should ship as a file rather than rebuild.
  if ((node as SceneNode & { isAsset?: boolean }).isAsset === true) props.asset = true
  if (Array.isArray(bag.exportSettings) && bag.exportSettings.length > 0) {
    props.exports = readExports(bag.exportSettings as ExportSettings[])
  }
  if (bag.devStatus && typeof bag.devStatus === 'object') {
    const status = bag.devStatus as { type: string; description?: string }
    props.devStatus = status.description ? { type: status.type, description: status.description } : status.type
  }
  if (bag.sectionContentsHidden === true) props.contentsHidden = true
  if (bag.isExposedInstance === true) props.exposed = true
  if (Array.isArray(bag.guides) && bag.guides.length > 0) {
    props.guides = (bag.guides as Guide[]).map((guide) => ({ axis: guide.axis, offset: round(guide.offset) }))
  }
  if (Object.keys((bag.explicitVariableModes as Record<string, string> | undefined) ?? {}).length > 0) {
    const modes = await readModes(node).catch(() => ({}))
    if (Object.keys(modes).length > 0) props.modes = modes
  }
  try {
    const relaunch = node.getRelaunchData()
    if (Object.keys(relaunch).length > 0) props.relaunch = relaunch
  } catch {
    /* a node inside an instance answers with a throw; it has none of its own */
  }
}

async function describeNode(node: SceneNode, withProps: boolean): Promise<Record<string, unknown>> {
  const base: Record<string, unknown> = {
    id: node.id,
    name: node.name,
    type: node.type,
    ...(node.parent ? { parent: { id: node.parent.id, name: node.parent.name } } : {}),
    ...('children' in node ? { childCount: node.children.length } : {}),
  }
  if (!withProps) return base

  const bag = node as unknown as Record<string, unknown>
  const round = (value: unknown) => (typeof value === 'number' ? Math.round(value * 100) / 100 : value)
  const props: Record<string, unknown> = {
    x: round(bag.x),
    y: round(bag.y),
    width: round(bag.width),
    height: round(bag.height),
    ...(bag.visible === false ? { visible: false } : {}),
    ...(typeof bag.opacity === 'number' && bag.opacity < 1 ? { opacity: round(bag.opacity) } : {}),
    // 3D (beta): the same shape the transform3d / transformOrigin / scene3d props take, so a tilted
    // card read and sent back stays tilted. Nothing when the layer is flat.
    ...(describe3d(bag) ?? {}),
    ...('fills' in bag ? { fill: await traced(node, 'fills', () => readPaintsForWrite(bag.fills, variableNameOf, figma.mixed)) } : {}),
    // Beside the line, the settings themselves: what a read hands over is what a write takes,
    // which is the only way to put the same shader on another layer.
    // `animated` lists the settings that are keyframed: Figma leaves those out of `properties`.
    ...(describeShaderPaints(bag.fills).length > 0
      ? { shader: describeShaderPaints(bag.fills, (bag.manualKeyframeTracks as { fills?: unknown } | undefined)?.fills) }
      : {}),
    // On an INSTANCE, empty is a decision. Everywhere else a layer without a stroke is the
    // ordinary case and saying so on every read would be noise; on an instance it is the
    // designer having taken the component's line off, and a read that stays silent about it
    // rebuilds the line.
    ...(node.type === 'INSTANCE' && Array.isArray(bag.strokes) && bag.strokes.length === 0 ? { stroke: 'none' } : {}),
    ...(node.type === 'INSTANCE' && Array.isArray(bag.fills) && bag.fills.length === 0 ? { fill: 'none' } : {}),
    ...('strokes' in bag && Array.isArray(bag.strokes) && bag.strokes.length > 0
      ? {
          stroke: await traced(node, 'strokes', () => readPaintsForWrite(bag.strokes, variableNameOf, figma.mixed)),
          // Only when it is one: a stroke of mixed weights reads as nothing here, and `null` was
          // being sent back as a weight and refused.
          ...(typeof bag.strokeWeight === 'number' ? { strokeWeight: round(bag.strokeWeight) } : {}),
          // The rest of the stroke, when it is not the default — a read that omits the dashes
          // cannot be edited and sent back, which is the whole promise of this shape.
          ...(typeof bag.strokeAlign === 'string' && bag.strokeAlign !== 'INSIDE' ? { strokeAlign: bag.strokeAlign } : {}),
          ...(Array.isArray(bag.dashPattern) && bag.dashPattern.length > 0 ? { strokeDashes: bag.dashPattern } : {}),
          ...(bag.complexStrokeProperties && (bag.complexStrokeProperties as { type?: string }).type !== 'BASIC'
            ? { brush: describeBrush(bag.complexStrokeProperties) }
            : {}),
          // How the width varies along the line — a named profile or the points themselves. A
          // stroke drawn with a taper read back as a plain one, and the copy came out uniform.
          ...(describeProfile(bag.variableWidthStrokeProperties)
            ? { strokeProfile: describeProfile(bag.variableWidthStrokeProperties) }
            : {}),
          ...(typeof bag.strokeCap === 'string' && bag.strokeCap !== 'NONE' ? { strokeCap: bag.strokeCap } : {}),
          ...(typeof bag.strokeJoin === 'string' && bag.strokeJoin !== 'MITER' ? { strokeJoin: bag.strokeJoin } : {}),
        }
      : {}),
    // Zero is the absence of a corner radius, not a value: printing it on every vector and line
    // made a reading that could not be sent back — Figma answers a radius on a VECTOR with
    // "object is not extensible".
    ...(typeof bag.cornerRadius === 'number' && bag.cornerRadius > 0 ? { cornerRadius: round(bag.cornerRadius) } : {}),
    // The array the write takes, not the sentence it used to be: an elevation that reads as
    // `"drop shadow #0A1F44 @0.2 0,4 blur 12"` cannot be sent back, and half a screen's design is
    // its shadows.
    ...(Array.isArray(bag.effects) && bag.effects.length > 0 ? { effects: await traced(node, 'effects', () => readEffects(bag.effects)) } : {}),
    // The list `grid` takes back, tokens and all — a grid that follows the breakpoint tokens copies as one that still does.
    ...(Array.isArray(bag.layoutGrids) && bag.layoutGrids.length > 0 ? { grid: await traced(node, 'grids', () => readGrids(bag.layoutGrids)) } : {}),
    ...(Array.isArray(bag.animationStyles) && bag.animationStyles.length > 0
      ? { animation: await traced(node, 'animation styles', () => describeAnimation(bag.animationStyles)) }
      : {}),
    // The length of the timeline, in the word the write takes. The ids beside it were the read
    // naming Figma's own bookkeeping — a caller can neither use them nor send them back.
    // Only a timeline this node actually owns. Figma hands out a placeholder `-1:-1` to nodes
    // that merely sit near one, and a reading of that came back as "No timeline found".
    ...(Array.isArray(bag.timelines) && bag.timelines.length > 0 && !(bag.timelines as Timeline[])[0].id.startsWith('-1')
      ? { timeline: (bag.timelines as Timeline[])[0].duration }
      : {}),
    ...(readKeyframes(bag.manualKeyframeTracks)),
    ...(await traced(node, 'variable bindings', () => describeBindings(bag.boundVariables))),
    ...(typeof bag.overflowDirection === 'string' && bag.overflowDirection !== 'NONE'
      ? { scroll: bag.overflowDirection }
      : {}),
    ...(typeof bag.numberOfFixedChildren === 'number' && bag.numberOfFixedChildren > 0
      ? { fixedChildren: bag.numberOfFixedChildren }
      : {}),
    ...(typeof bag.blendMode === 'string' && bag.blendMode !== 'PASS_THROUGH' && bag.blendMode !== 'NORMAL'
      ? { blendMode: bag.blendMode }
      : {}),
    // The styles the layer follows. Written and never read until now, so a heading in "H1" came
    // back as loose numbers and its copy followed nothing.
    ...(await styleLinks(node)),
  }
  if ('layoutMode' in bag && bag.layoutMode !== 'NONE') {
    props.layout = {
      mode: bag.layoutMode,
      gap: round(bag.itemSpacing),
      padding: [bag.paddingTop, bag.paddingRight, bag.paddingBottom, bag.paddingLeft].map(round),
      primaryAxis: bag.primaryAxisAlignItems,
      counterAxis: bag.counterAxisAlignItems,
      ...(bag.layoutWrap === 'WRAP' ? { wrap: true, wrapGap: round(bag.counterAxisSpacing) } : {}),
      ...(bag.layoutWrap === 'WRAP' && bag.counterAxisAlignContent === 'SPACE_BETWEEN' ? { alignContent: 'SPACE_BETWEEN' } : {}),
      ...(bag.layoutMode === 'GRID' ? readGridLayout(bag) : {}),
    }
  }
  // How the node is sized inside ITS parent — invisible in a read until now, which made a frame
  // that quietly hugged instead of holding its width impossible to diagnose from the outside.
  if (typeof bag.layoutSizingHorizontal === 'string') {
    props.sizing = { horizontal: bag.layoutSizingHorizontal, vertical: bag.layoutSizingVertical }
  }
  if (bag.layoutPositioning === 'ABSOLUTE') props.absolute = true
  // A transform group's repeat, in the words it is written with: one spec when every child
  // repeats the same way (the only way NODE_GROUP makes one), a list when they differ.
  if (node.type === 'TRANSFORM_GROUP' && Array.isArray(bag.transformModifiers) && bag.transformModifiers.length > 0) {
    const words = (bag.transformModifiers as Record<string, unknown>[]).map(repeatWords)
    const same = words.every((one) => JSON.stringify(one) === JSON.stringify(words[0]))
    props.repeat = same ? words[0] : words
  }
  // Where text on a path begins. Left out, a copy starts at the first segment's beginning — on a
  // circle that is the text turned to wherever the outline happens to start.
  if (node.type === 'TEXT_PATH') {
    const start = (bag as { textPathStartData?: { segment: number; position: number } }).textPathStartData
    if (start && (start.segment !== 0 || start.position !== 0)) {
      props.textStart = [start.segment, Math.round(start.position * 10000) / 10000]
    }
  }
  // A slot that breaks its own limits — too few, too many, or something the property does not
  // prefer — is a component in a state the design system says it should not be in.
  if (node.type === 'SLOT' && Array.isArray(bag.limitViolations) && bag.limitViolations.length > 0) {
    props.slotViolations = bag.limitViolations
  }
  if (typeof bag.gridRowSpan === 'number' && (bag.gridRowSpan > 1 || (bag.gridColumnSpan as number) > 1)) {
    props.gridSpan = { rows: bag.gridRowSpan, columns: bag.gridColumnSpan }
  }
  const vertical = typeof bag.gridChildVerticalAlign === 'string' ? bag.gridChildVerticalAlign : 'AUTO'
  const horizontal = typeof bag.gridChildHorizontalAlign === 'string' ? bag.gridChildHorizontalAlign : 'AUTO'
  // One word while only the vertical axis says something — the spelling every earlier read used —
  // and both axes once the horizontal one does, so neither is lost on the way back.
  if (horizontal !== 'AUTO') {
    props.gridAlign = { horizontal, ...(vertical !== 'AUTO' ? { vertical } : {}) }
  } else if (vertical !== 'AUTO') props.gridAlign = vertical
  // A child's cell is only its own decision in a MANUAL grid; in an auto-flowing one the grid
  // placed it, and writing the cell back would pin what was meant to flow.
  const parentBag = node.parent as unknown as Record<string, unknown> | null
  if (
    parentBag?.layoutMode === 'GRID' &&
    parentBag.gridItemsPositioning !== 'ROW_AUTO_FLOW' &&
    typeof bag.gridRowAnchorIndex === 'number' &&
    typeof bag.gridColumnAnchorIndex === 'number' &&
    bag.layoutPositioning !== 'ABSOLUTE'
  ) {
    props.gridCell = { row: bag.gridRowAnchorIndex, column: bag.gridColumnAnchorIndex }
  }
  for (const bound of ['minWidth', 'maxWidth', 'minHeight', 'maxHeight'] as const) {
    if (typeof bag[bound] === 'number') props[bound] = bag[bound]
  }
  // A table cell is not a layer and has no plugin data to ask about.
  const keys = typeof node.getPluginDataKeys === 'function' ? node.getPluginDataKeys() : []
  if (keys.length > 0) {
    const data: Record<string, string> = {}
    for (const key of keys) data[key] = node.getPluginData(key)
    props.data = data
  }
  // `reactions`, not a `getReactionsAsync` — that method does not exist, which is why this read
  // answered `undefined` for a node whose links had just been set.
  const linked = node as SceneNode & { reactions?: readonly Reaction[] }
  if (Array.isArray(linked.reactions) && linked.reactions.length > 0) {
    // The array `links` takes on the way in, not the sentence it used to be. The prose said
    // everything — `"press → 570:15184 (CHANGE_TO) DISSOLVE 0.05s"` — and could be sent nowhere,
    // so a screen with a prototype could be read and never rebuilt.
    props.links = sendableLinks(linked.reactions)
  }
  const shape = bag.vectorNetwork as VectorNetwork | undefined
  if (shape && Array.isArray(shape.vertices) && shape.vertices.length > 0) {
    // The network itself when it is icon-sized, so a copy is the same drawing; a count past that.
    props.network =
      shape.vertices.length <= NETWORK_READ_LIMIT
        ? readNetwork(shape)
        : `${shape.vertices.length} point(s), ${shape.segments.length} segment(s)${
            shape.regions?.length ? `, ${shape.regions.length} region(s)` : ''
          }`
  }
  await readShape(node, props)
  if (node.type === 'INSTANCE') {
    // What an instance IS, in the words the catalogue uses — the question anyone asks of a screen
    // they are about to build another one like.
    const main = await traced(node, 'the main component', () => node.getMainComponentAsync().catch(() => null))
    // The SET's name when there is one: that is what the catalogue calls it, and a variant's own
    // name is the axis values ("Size=Large, State=Default"), which nobody can instantiate from.
    const owner = main && main.parent?.type === 'COMPONENT_SET' ? main.parent : main
    props.component = owner?.name ?? '(unavailable)'
    // `{ name: value }` — the shape `properties` takes on the way in. It used to read as
    // `"Label=Готово · Show dot=false"`, which is one readable line and could not be sent back.
    const settings: Record<string, string | boolean | { variable: string }> = {}
    const slots: string[] = []
    for (const [key, entry] of Object.entries(
      node.componentProperties as unknown as Record<string, { value?: unknown; type?: string; boundVariables?: { value?: VariableAlias } }>
    )) {
      const name = humanPropertyName(key)
      // A slot holds a node, not a value: there is nothing here for a write to set, so it is
      // reported as the fact it is rather than as a property that failed to travel.
      if (entry?.type === 'SLOT' || entry?.value === undefined) {
        slots.push(name)
        continue
      }
      // A property that follows a token says so, in the words `properties` takes it back in.
      const bound = entry.boundVariables?.value?.id
      const variable = bound ? await figma.variables.getVariableByIdAsync(bound).catch(() => null) : null
      settings[name] = bound ? { variable: variable?.name ?? bound } : (entry.value as string | boolean)
    }
    if (Object.keys(settings).length > 0) props.properties = settings
    if (slots.length > 0) props.slots = slots

    // What the designer changed INSIDE this instance. Without it a copy comes back with every
    // row at its default height — the missing tenth that makes a screen look wrong.
    const overrides = await traced(node, 'instance overrides', () =>
      readOverrides(node, (child) => describeNode(child, true).then((one) => (one.props ?? {}) as Record<string, unknown>))
    )
    if (overrides.length > 0) props.overrides = overrides
  }
  // What Dev Mode shows beside the layer: where its code lives, and what the designer wrote for
  // whoever writes it. A handoff that carries neither is the export answering half the question.
  // Dev resources are a Design and Dev Mode notion; elsewhere the method is not there to call.
  // Measured live: in FigJam and Slides the method exists and takes tens of seconds to say nothing.
  const devEditor = figma.editorType === 'figma' || figma.editorType === 'dev'
  // And they live on Figma's servers: offline, the call never settles, so it is capped (devLinksOf).
  const links = devEditor && typeof node.getDevResourcesAsync === 'function' ? await traced(node, 'Dev Mode links', () => devLinksOf(node)) : []
  if (typeof links === 'string') props.unread = `Dev Mode links — ${links}, so they are left out of this read`
  const own = (typeof links === 'string' ? [] : links).filter((link) => link.nodeId === node.id)
  if (own.length > 0) props.devLinks = own.map((link) => ({ name: link.name, url: link.url }))
  const notes = (node as unknown as { annotations?: ReadonlyArray<Annotation> }).annotations ?? []
  if (notes.length > 0) props.annotations = await traced(node, 'annotations', () => describeAnnotations(notes))
  if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') {
    // Read by id, a component was indistinguishable from a frame: what it can be told, what it is
    // for and where its documentation lives were all things only COMPONENT_CATALOG knew. An agent
    // that has just made one and wants to check it asks here.
    const owner = node as ComponentNode | ComponentSetNode
    let definitions: Record<string, unknown> = {}
    try {
      definitions = owner.componentPropertyDefinitions as unknown as Record<string, unknown>
    } catch {
      /* a variant answers with a throw — the axes belong to its set, which reports them itself */
    }
    const line = describePropertyDefinitions(
      (definitions ?? {}) as Parameters<typeof describePropertyDefinitions>[0]
    )
    if (line) props.properties = line
    // Whole and in markdown, which is what the panel shows and what `description` writes back. It
    // was cut at 200 characters when it was only something to look at.
    const description = (owner.descriptionMarkdown || owner.description || '').trim()
    if (description) props.description = description
    const documentation = (owner.documentationLinks ?? []).map((link) => link.uri)
    if (documentation.length > 0) props.documentation = documentation
    if (node.type === 'COMPONENT' && node.parent?.type === 'COMPONENT_SET') props.variantOf = node.parent.name
    // How anyone in another file instantiates it — the one identifier that outlives this document.
    props.key = owner.key
  }
  // A TEXT_PATH is text too — Figma Draw gives it every text property and a different type.
  // How the underline is drawn, beyond Figma's defaults — mixed values are left to the runs.
  if ((node.type === 'TEXT' || node.type === 'TEXT_PATH') && bag.textDecoration !== 'NONE') {
    const decoration = decorationWords(bag)
    if (decoration) props.decoration = decoration
  }
  if (node.type === 'TEXT' || node.type === 'TEXT_PATH') {
    props.text = node.characters
    props.fontSize = node.fontSize === figma.mixed ? 'mixed' : round(node.fontSize)
    // `{ family, style }`, not "Inter Regular": the write takes the pair and refuses the string,
    // and a font family can hold spaces ("Museo Sans 700"), so no parser could tell the two apart.
    // A variable font carries its axis values along, or the read would flatten a 550-weight
    // heading to its nearest named instance and write it back at the wrong weight.
    props.fontName = node.fontName === figma.mixed ? 'mixed' : writableFont(node.fontName)
    props.textAlign = node.textAlignHorizontal
    // Everything below is the promise this shape makes everywhere else: a read complete enough to
    // be sent back as a write. The box's own behaviour is always said, since it decides what a
    // width even means here; the rest is said when it differs from the default, so a plain
    // paragraph still reads as four lines rather than twenty.
    if (node.textAlignVertical !== 'TOP') props.verticalAlign = node.textAlignVertical
    const t = node as unknown as {
      textAutoResize?: unknown
      textCase?: unknown
      textDecoration?: unknown
      letterSpacing?: unknown
      lineHeight?: unknown
      paragraphSpacing?: number
      paragraphIndent?: number
      listSpacing?: number
      textTruncation?: unknown
      maxLines?: number | null
      hyperlink?: { value?: string } | null | symbol
      hangingPunctuation?: boolean
      hangingList?: boolean
      leadingTrim?: unknown
      autoRename?: boolean
      textWrapStyle?: unknown
    }
    if (typeof t.textAutoResize === 'string') props.autoResize = t.textAutoResize
    if (plain(t.textCase) !== 'ORIGINAL') props.textCase = plain(t.textCase)
    if (plain(t.textDecoration) !== 'NONE') props.textDecoration = plain(t.textDecoration)
    const tracking = textMeasure(t.letterSpacing)
    if (tracking !== '0px' && tracking !== '0%') props.letterSpacing = tracking
    const leading = textMeasure(t.lineHeight)
    if (leading !== 'auto') props.lineHeight = leading
    if (t.paragraphSpacing) props.paragraphSpacing = t.paragraphSpacing
    if (t.paragraphIndent) props.paragraphIndent = t.paragraphIndent
    if (t.listSpacing) props.listSpacing = t.listSpacing
    // `textTruncation`, not `textTruncate`: the read asked for a property Figma does not have,
    // so a truncated layer came back looking like a plain one.
    if (t.textTruncation === 'ENDING') {
      props.truncate = true
      if (typeof t.maxLines === 'number') props.maxLines = t.maxLines
    }
    if (t.hyperlink) props.link = t.hyperlink === figma.mixed ? 'mixed' : ((t.hyperlink as { value?: string }).value ?? '')
    if (t.hangingPunctuation) props.hangingPunctuation = true
    if (t.hangingList) props.hangingList = true
    const trim = plain(t.leadingTrim)
    if (trim && trim !== 'NONE') props.leadingTrim = trim
    // Only when it is on: setting characters turns it off, so `false` is the state of every layer
    // written from here and carries no news.
    if (t.autoRename === true) props.autoRename = true
    if (typeof t.textWrapStyle === 'string' && t.textWrapStyle !== 'AUTO') props.textWrap = t.textWrapStyle

    // A paragraph with one word in another size read back as uniform: `runs` were written and
    // never returned, so the read could not be sent. Each run carries only what DIFFERS from the
    // layer above — the layer's own values are already in this same object — and the shape is the
    // one `runs` takes on the way in.
    const { runs, paragraphs, partlyBound } = await traced(node, 'text runs', () => textRuns(node))
    // A list the whole text shares is the layer's — one bulleted block is ONE run, never printed.
    Object.assign(props, paragraphs)
    // Bound on some characters only: said by the runs, not by the layer.
    if (props.bind && partlyBound.length > 0) {
      const bind = { ...(props.bind as Record<string, string>) }
      for (const field of partlyBound) delete bind[field]
      if (Object.keys(bind).length > 0) props.bind = bind
      else delete props.bind
    }
    if (runs.length > 1) props.runs = runs
  }
  Object.assign(props, await traced(node, 'board properties', () => boardProps(node)))
  // A FigJam shape's and a connector's corner is the shape's own business: read-only, and sending
  // it back is refused with "object is not extensible" (measured live).
  if (node.type === 'SHAPE_WITH_TEXT' || node.type === 'CONNECTOR') delete props.cornerRadius
  return { ...base, props }
}

/**
 * What a FigJam, Slides or Buzz node is, in the words the write takes: a sticky's words and
 * width, a shape's kind, what a connector joins, a code block's code, a table's cells, a slide's
 * transition, a Buzz asset's format. Empty for everything Figma Design makes.
 */
async function boardProps(node: SceneNode): Promise<Record<string, unknown>> {
  const props: Record<string, unknown> = {}
  const bag = node as unknown as Record<string, unknown>
  if (node.type === 'STICKY' || node.type === 'SHAPE_WITH_TEXT' || node.type === 'CONNECTOR') {
    const text = node.text
    if (text.characters !== '') props.text = text.characters
    if (text.fontSize !== figma.mixed) props.fontSize = Math.round(text.fontSize * 100) / 100
    if (text.fontName !== figma.mixed) props.fontName = writableFont(text.fontName)
  }
  if (node.type === 'STICKY') {
    if (node.authorName) props.author = node.authorName
    if (node.isWideWidth) props.wide = true
    if (!node.authorVisible) props.authorVisible = false
  }
  if (node.type === 'SHAPE_WITH_TEXT') props.shapeType = node.shapeType
  if (node.type === 'CONNECTOR') {
    props.connector = connectorWords(bag, pageIdOf(node))
  }
  if (node.type === 'CODE_BLOCK') {
    props.code = node.code
    props.codeLanguage = node.codeLanguage
  }
  if (node.type === 'TABLE') props.table = tableWords(node)
  // Stuck to a frame or a shape on a FigJam board — move that and this moves with it.
  const stuck = (bag as { stuckTo?: SceneNode | null }).stuckTo
  if (figma.editorType === 'figjam' && stuck) props.stuckTo = stuck.id
  if (node.type === 'SLIDE') {
    if (node.isSkippedSlide) props.skipped = true
    const transition = transitionWords(node.getSlideTransition())
    if (transition) props.transition = transition
  }
  // Who stamped it — needs the `fileusers` permission and a stamp made after mid-2022.
  if (node.type === 'STAMP') {
    const author = await node.getAuthorAsync().catch(() => null)
    if (author) props.author = author.name
  }
  // What a pasted link became: the embed or the unfurled card, and the page it points at.
  if (node.type === 'EMBED') props.preview = { ...node.embedData }
  if (node.type === 'LINK_UNFURL') props.preview = { ...node.linkUnfurlData }
  // A widget's state belongs to the widget's own code — only that widget can write it, so it is
  // reported as the fact it is.
  if (node.type === 'WIDGET') props.widget = { id: node.widgetId, state: node.widgetSyncedState }
  if (node.type === 'INTERACTIVE_SLIDE_ELEMENT') props.interactive = node.interactiveSlideElementType
  if (figma.editorType === 'buzz') {
    const asset = figma.buzz.getBuzzAssetTypeForNode(node)
    if (asset) props.assetType = asset
  }
  return props
}

/* ------------------------------------------------------------------ user modules */

/**
 * Modules a designer installed, held in memory and backed by `clientStorage`.
 *
 * They are read once when the plugin opens and rewritten whenever one is installed or removed,
 * so the list the channel answers from is the list on disk. Everything about whether a module
 * is *usable* — whether it parses, what it may call, whether one of its steps names a command
 * this build does not have — is decided in `src/modules/`, which knows nothing about Figma.
 */
const MODULES_KEY = 'allcrewChannel.v1.userModules'

let userModules: RegisteredModule[] = []

async function readStoredModules(): Promise<Record<string, StoredModule>> {
  const stored = await figma.clientStorage.getAsync(MODULES_KEY)
  return stored && typeof stored === 'object' ? (stored as Record<string, StoredModule>) : {}
}

async function loadUserModules(): Promise<void> {
  try {
    userModules = registerModules(await readStoredModules(), UI_COMMANDS)
  } catch (error) {
    // A plugin that opens without its modules is workable; one that refuses to open is not.
    console.warn('[modules] could not be read', error)
    userModules = []
  }
}

/** The version of what is stored, for telling an upgrade from a reinstall. Read off the file
 * rather than a stored field: the file is the thing that carries a version. */
function versionOf(entry: StoredModule | undefined): string | null {
  const file = entry?.file
  const version = file && typeof file === 'object' ? (file as { version?: unknown }).version : null
  return typeof version === 'string' ? version : null
}

/** Declared defaults overlaid with compatible persisted values. */
function moduleStateOf(entry: RegisteredModule): Record<string, unknown> {
  return entry.module ? migrateModuleState(entry.module, entry.stored?.state) : {}
}

function redactedModuleState(entry: RegisteredModule): Record<string, unknown> {
  return entry.module ? redactModuleState(entry.module, moduleStateOf(entry)) : {}
}

function moduleSecretsSet(entry: RegisteredModule): string[] {
  const state = moduleStateOf(entry)
  return Object.entries(entry.module?.state ?? {})
    .filter(([name, field]) => field.secret && typeof state[name] === 'string' && state[name] !== '')
    .map(([name]) => name)
}

async function writeStoredModules(next: Record<string, StoredModule>): Promise<void> {
  const problems = moduleStorageProblems(next)
  if (problems.length > 0) throw new Error(problems.join('; '))
  await figma.clientStorage.setAsync(MODULES_KEY, next)
  userModules = registerModules(next, UI_COMMANDS)
}

class ModuleValidationError extends Error {
  constructor(readonly problems: ModuleProblem[]) {
    super(problems.map((problem) => `${problem.path || '(root)'}: ${problem.message}`).join('\n'))
  }
}

async function installUserModule(
  file: unknown,
  options: { replace: boolean; allowDowngrade: boolean },
): Promise<{ module: UserModule; replaced: boolean; previousVersion: string | null }> {
  const storedFile = typeof file === 'string' ? JSON.parse(file) as unknown : file
  const size = JSON.stringify(storedFile ?? null).length
  if (size > MODULE_SIZE_LIMIT) throw new Error(`the module is ${size} bytes; the limit is ${MODULE_SIZE_LIMIT}`)
  const { module, problems } = parseUserModule(storedFile, UI_COMMANDS)
  if (!module) throw new ModuleValidationError(problems)

  const stored = await readStoredModules()
  const existing = stored[module.id]
  if (existing && !options.replace) throw new Error(`"${module.id}" is already installed — pass replace: true to overwrite it`)
  if (!existing && Object.keys(stored).length >= MODULE_COUNT_LIMIT) {
    throw new Error(`module count limit ${MODULE_COUNT_LIMIT} reached`)
  }
  const previousVersion = versionOf(existing)
  if (previousVersion && compareModuleVersions(module.version, previousVersion) < 0 && !options.allowDowngrade) {
    throw new Error(`refusing downgrade from ${previousVersion} to ${module.version} — pass allowDowngrade: true to make that explicit`)
  }
  const now = new Date().toISOString()
  await writeStoredModules({
    ...stored,
    [module.id]: {
      file: storedFile,
      state: migrateModuleState(module, existing?.state),
      installedAt: existing?.installedAt ?? now,
      ...(existing ? { updatedAt: now } : {}),
      ...(existing?.disabled === true ? { disabled: true } : {}),
    },
  })
  return { module, replaced: Boolean(existing), previousVersion }
}

async function configureUserModule(
  id: string,
  enabled: boolean | undefined,
  rawState: unknown,
): Promise<Record<string, unknown>> {
  const entry = userModules.find((candidate) => candidate.id === id)
  if (!entry?.module) throw new Error(`no usable module "${id}"`)
  const stored = await readStoredModules()
  const held = stored[id]
  if (!held) throw new Error(`module "${id}" is not installed`)
  const state = moduleStateOf(entry)
  if (rawState !== undefined) {
    if (typeof rawState !== 'object' || rawState === null || Array.isArray(rawState)) throw new Error('state must be an object')
    for (const [name, value] of Object.entries(rawState as Record<string, unknown>)) {
      const field = entry.module.state[name]
      if (!field) throw new Error(`module "${id}" declares no field "${name}"`)
      const error = moduleStateValueError(field, value)
      if (error) throw new Error(`"${name}" ${error}`)
      state[name] = value
    }
  }
  await writeStoredModules({
    ...stored,
    [id]: {
      ...held,
      state,
      ...(enabled === undefined ? {} : { disabled: !enabled }),
      updatedAt: new Date().toISOString(),
    },
  })
  const updated = userModules.find((candidate) => candidate.id === id)!
  return { module: describeModules([updated])[0], state: redactedModuleState(updated) }
}

async function setUserModuleEnabled(id: string, enabled: boolean): Promise<RegisteredModule> {
  const stored = await readStoredModules()
  const held = stored[id]
  if (!held) throw new Error(`no module "${id}" is installed`)
  await writeStoredModules({
    ...stored,
    [id]: { ...held, disabled: !enabled, updatedAt: new Date().toISOString() },
  })
  return userModules.find((candidate) => candidate.id === id)!
}

async function removeUserModule(id: string): Promise<void> {
  const stored = await readStoredModules()
  if (!(id in stored)) throw new Error(`no module "${id}" is installed`)
  const { [id]: _removed, ...rest } = stored
  await writeStoredModules(rest)
}

/**
 * The agent side of a module.
 *
 * Registered as a provider rather than imported by the channel: the list changes while the
 * plugin runs, and `plugin.call` should dispatch against what is installed now. The steps go
 * back through `handleUiMessage` — a module command is a pipeline over the plugin's own
 * commands, and it gets no way to reach anything the panel could not.
 */
setModuleProvider({
  commands: () => moduleCommandDefs(userModules),
  unavailable: (name) => {
    const found = findModuleCommand(userModules, name)
    return found && 'error' in found ? found.error : null
  },
  async run(name, params) {
    const found = findModuleCommand(userModules, name)
    if (!found) throw new Error(`unknown module command "${name}"`)
    if ('error' in found) throw new Error(found.error)

    const { confirm, ...rest } = params as Record<string, unknown>
    const report = await runModuleCommand(found.module, found.command, rest, {
      call: (message) => handleUiMessage(message as PluginMessage),
      // Each step gets its own recording inside whatever the caller already opened, so a step
      // can read its own answer without hiding it from the run as a whole.
      record: async (work) => {
        const sink = beginRecording()
        try {
          await work()
        } finally {
          endRecording(sink)
        }
        return sink
      },
      confirmed: confirm === true,
      state: moduleStateOf(found.entry),
    })

    // What the run kept is written back under the module's own id, and only the fields it
    // declared — see `runModuleCommand`.
    if (report.ok) {
      const stored = await readStoredModules()
      const entry = stored[found.entry.id]
      if (entry) await writeStoredModules({ ...stored, [found.entry.id]: { ...entry, state: report.state } })
    }
    return { ...report, state: redactModuleState(found.module, report.state) }
  },
})

setModuleAdminProvider({
  list: () => describeModules(userModules),
  inspect(id) {
    const entry = userModules.find((candidate) => candidate.id === id)
    if (!entry) throw new Error(`no module "${id}" is installed`)
    return {
      ...describeModules([entry])[0],
      file: entry.stored.file,
      state: redactedModuleState(entry),
      secretFields: Object.entries(entry.module?.state ?? {}).filter(([, field]) => field.secret).map(([name]) => name),
    }
  },
  async install(file, allowDowngrade) {
    const result = await installUserModule(file, { replace: true, allowDowngrade })
    const capabilities = moduleCapabilities(result.module, UI_COMMANDS)
    postToUi({
      type: 'MODULE_INSTALLED',
      id: result.module.id,
      replaced: result.replaced,
      capabilities,
      modules: describeModules(userModules),
    })
    figma.notify(
      nativeLocale.russian
        ? `${result.replaced ? 'Обновлён' : 'Установлен'} модуль «${result.module.name}»`
        : `${result.replaced ? 'Updated' : 'Installed'} "${result.module.name}"`)
    return {
      id: result.module.id,
      version: result.module.version,
      replaced: result.replaced,
      ...(result.previousVersion ? { previousVersion: result.previousVersion } : {}),
      capabilities,
    }
  },
  async configure(id, enabled, state) {
    let result: Record<string, unknown>
    if (state === undefined && enabled !== undefined) {
      const updated = await setUserModuleEnabled(id, enabled)
      result = { module: describeModules([updated])[0], state: redactedModuleState(updated) }
    } else {
      result = await configureUserModule(id, enabled, state)
    }
    const entry = userModules.find((candidate) => candidate.id === id)
    postToUi({ type: 'MODULES', modules: describeModules(userModules), limitBytes: MODULE_SIZE_LIMIT })
    postToUi({ type: 'MODULE_STATE', id, state: result.state, secretsSet: entry ? moduleSecretsSet(entry) : [] })
    return result
  },
  async remove(id) {
    await removeUserModule(id)
    postToUi({ type: 'MODULE_REMOVED', id, modules: describeModules(userModules) })
    figma.notify(
      nativeLocale.russian
        ? `Удалён модуль «${id}»`
        : `Removed "${id}"`)
    return { id, removed: true }
  },
  export(id, includeState) {
    const entry = userModules.find((candidate) => candidate.id === id)
    if (!entry) throw new Error(`no module "${id}" is installed`)
    return {
      id,
      file: entry.stored.file,
      json: JSON.stringify(entry.stored.file, null, 2),
      ...(includeState ? { state: redactedModuleState(entry) } : {}),
      secretFieldsOmitted: Object.entries(entry.module?.state ?? {}).filter(([, field]) => field.secret).map(([name]) => name),
    }
  },
})

/* ------------------------------------------------------------------ message handler */

/**
 * A command declining to run, out loud.
 *
 * Several cases used to guard a precondition and `break` — no reply, no notice, nothing. For
 * the panel that is invisible and harmless: the operator picked the node from a list this
 * plugin built, so the precondition held by construction. For anything driving the same
 * commands from outside it is a dead end, and three different failures — node absent, wrong
 * type, no scan yet — arrive as the identical empty answer.
 *
 * One reply type for all of them, rather than an area-specific `*_ERROR` each: a refusal is a
 * refusal, and the caller should have exactly one thing to look for. The panel ignores it, as
 * it ignored the silence, so nothing the designer sees changes.
 */
function refuse(command: PluginMessage['type'], reason: string): void {
  postToUi({ type: 'COMMAND_REFUSED', command, reason })
}

/**
 * One switch, and every feature this plugin has hangs off it.
 *
 * A named function rather than an inline arrow because it has two callers now: the panel, and
 * the agent channel — `plugin.call` runs a command by handing this the very message a click
 * would have sent, which is what stops the listener from being a permanent subset of the
 * plugin (see `agent/plugin-ops.ts`).
 *
 * Each case carries an `@agent read|write|deny:` marker. It is the one line to write when
 * adding a command: `build.mjs` extracts it into the table the channel authorises against, and
 * a case that ships without one is treated as a write.
 */
/**
 * The design-token package — tokens, DESIGN.md, COMPONENTS.md and the previews — built from the
 * saved settings, with whatever the caller overrides for this one build.
 */
async function buildTokenPackage(flags: {
  docs?: { componentDocs?: boolean; componentPreviews?: boolean; previewBudgetMb?: number }
  tokens?: { includeLibraries?: boolean; emitNative?: boolean }
}) {
  const saved = withFileDocs(await loadExportOptions())
  // The call's own flags win over the saved ones: an agent asking for a native package must
  // not depend on what the designer last toggled in a UI it cannot see.
  const options = {
    ...saved,
    tokens: {
      ...saved.tokens,
      ...(flags.tokens?.includeLibraries === undefined ? {} : { includeLibraries: flags.tokens.includeLibraries }),
      ...(flags.tokens?.emitNative === undefined ? {} : { emitNative: flags.tokens.emitNative }),
    },
  }
  const { graph, libraryNote, aliasNote } = await readGraph(
    options.tokens.includeLibraries,
    options.themeMerges.groups
  )
  // Component configuration (description + doc link + props) is design intent that exists
  // nowhere in the token tree — collect it BEFORE building the package so DESIGN.md can
  // point at it, then ship COMPONENTS.md and the previews alongside the tokens.
  // The UI sends its live values so a package built right after a toggle reflects it —
  // stored options can still be one save behind.
  // What the file pins (docs.configure) wins over both: the same file ships the same docs for
  // everyone, and a panel one save behind cannot undo a pin set a moment ago.
  const pinnedDocs = readFileDocsConfig(figma.root as unknown as SharedDataHost)
  const docsOptions = { ...options.docs, ...(flags.docs ?? {}), ...(pinnedDocs ?? {}) }
  // Read against a deadline — the budget, or the agent run's own deadline less room to build the
  // package — and raced against a ceiling for a page load that never settles: past it the tokens
  // ship complete and the summary says what the docs left out.
  const docsDeadline = Date.now() + Math.min(COMPONENT_DOCS_BUDGET_MS - 15_000, timeLeft() - COMPONENT_DOCS_RESERVE_MS)
  const componentDocs: ComponentDocsResult = docsOptions.componentDocs
    ? await Promise.race([
        collectComponentDocs(docsOptions.componentPreviews, docsOptions.previewBudgetMb, undefined, docsDeadline),
        new Promise<ComponentDocsResult>((resolve) =>
          setTimeout(
            () =>
              resolve({
                docs: [],
                files: {},
                note: `Component docs left out: Figma had not loaded this file's pages after ${COMPONENT_DOCS_BUDGET_MS / 1000} s — the tokens are complete; export again in a while for COMPONENTS.md, or turn component docs off in Settings → Documentation`,
              }),
            COMPONENT_DOCS_BUDGET_MS
          )
        ),
      ])
    : { docs: [], files: {} }
  // `buildDesignTokens` writes COMPONENTS.md (it owns the token model the descriptions
  // resolve against); the previews are binary and travel separately.
  // The file's own guidelines (docs.write) ship with the package under guidelines/, and
  // DESIGN.md lists them — the instructions travel with the tokens they are about.
  const guidelines = readGuidelines(figma.root as unknown as SharedDataHost)
  const guidelinePaths = guidelines.files.map((file) => `guidelines/${file.path}`)
  const artifacts = buildDesignTokens(graph, options, undefined, componentDocs.docs, readRenameMap(), guidelinePaths)
  for (const path of Object.keys(componentDocs.files)) artifacts.files[path] = componentDocs.files[path]
  for (const file of guidelines.files) artifacts.files[`guidelines/${file.path}`] = file.text
  artifacts.summary.componentCount = componentDocs.docs.length
  artifacts.summary.previewCount = Object.keys(componentDocs.files).length
  // Previews asked for but none produced is a silent failure otherwise — surface the reason.
  if (docsOptions.componentPreviews && Object.keys(componentDocs.files).length === 0) {
    const reason = componentDocs.docs.find((doc) => doc.previewError)?.previewError
    artifacts.summary.previewError = reason ?? 'no components found to capture'
  }
  const notes: string[] = []
  if (libraryNote) notes.push(libraryNote)
  if (aliasNote) notes.push(aliasNote)
  if (componentDocs.note) notes.push(componentDocs.note)
  if (pinnedDocs) notes.push(`Documentation settings come from this file (${Object.keys(pinnedDocs).join(', ')}) — the same for everyone who exports it`)
  if (guidelines.manifest) {
    const damaged = guidelines.damaged.length > 0 ? ` — ${guidelines.damaged.length} stored incompletely: ${guidelines.damaged.join(', ')}` : ''
    notes.push(`Guidelines from this file: "${guidelines.manifest.name}", ${guidelines.files.length} file(s) under guidelines/${damaged}`)
    artifacts.summary.guidelines = guidelinesSummary(guidelines.manifest)
  }
  const pinnedTokens = readFileTokenConfig()
  if (pinnedTokens) {
    notes.push(`Token settings come from this file (${Object.keys(pinnedTokens).join(', ')}) — the same for everyone who exports it`)
  }
  if (notes.length > 0) {
    const existing = Array.isArray(artifacts.summary.notes) ? artifacts.summary.notes : []
    artifacts.summary.notes = [...existing, ...notes]
  }
  return { artifacts, options: { ...options, docs: { ...options.docs, ...(pinnedDocs ?? {}) } } }
}

/**
 * A package's documents onto the canvas: the Markdown at its root, with the images it names. The
 * bytes arrive however the caller had them — the export's own `Uint8Array`, or base64 from an
 * agent, whose JSON cannot carry bytes.
 */
async function docsToCanvas(files: Readonly<Record<string, unknown>>): Promise<PlacedDocs> {
  const images: Record<string, Uint8Array> = {}
  for (const [path, contents] of Object.entries(files)) {
    if (!/\.(png|jpe?g|gif|webp)$/i.test(path)) continue
    if (contents instanceof Uint8Array) images[path] = contents
    else if (contents && typeof (contents as { base64?: unknown }).base64 === 'string') {
      images[path] = figma.base64Decode((contents as { base64: string }).base64)
    }
  }
  const docs = docNames(files).map((name) => ({ name, markdown: files[name] as string }))
  return placeDocs(docs, images)
}

/**
 * What changed, recorded while somebody asked to know.
 *
 * Figma tells a plugin about changes as they happen and never afterwards, so an agent that wants
 * "what did the designer do since my last write" needs the plugin to have been listening. The page
 * events are per page under dynamic-page (the document-wide event would load every page first),
 * so the listener follows the designer from page to page; styles have one event for the file.
 */
interface ChangeEntry {
  seq: number
  at: string
  origin: 'LOCAL' | 'REMOTE'
  kind: string
  id: string
  page?: string
  type?: string
  name?: string
  properties?: string[]
}

const CHANGE_LOG_LIMIT = 1000

const changeWatch: { on: boolean; document: boolean; seq: number; log: ChangeEntry[]; page: PageNode | null } = {
  on: false,
  document: false,
  seq: 1,
  log: [],
  page: null,
}

function recordChange(entry: Omit<ChangeEntry, 'seq' | 'at'>): void {
  changeWatch.log.push({ seq: changeWatch.seq++, at: new Date().toISOString(), ...entry })
  if (changeWatch.log.length > CHANGE_LOG_LIMIT) changeWatch.log.splice(0, changeWatch.log.length - CHANGE_LOG_LIMIT)
}

function onNodeChange(event: NodeChangeEvent): void {
  const page = changeWatch.page?.name
  for (const change of event.nodeChanges) {
    const node = change.node as SceneNode | RemovedNode
    recordChange({
      origin: change.origin,
      kind: change.type,
      id: change.id,
      ...(page ? { page } : {}),
      type: node.type,
      // A removed node keeps its id and type and nothing else.
      ...('removed' in node && node.removed ? {} : { name: (node as SceneNode).name }),
      ...(change.type === 'PROPERTY_CHANGE' ? { properties: [...change.properties] } : {}),
    })
  }
}

function onStyleChange(event: StyleChangeEvent): void {
  for (const change of event.styleChanges) {
    recordChange({
      origin: change.origin,
      kind: change.type,
      id: change.id,
      ...(change.style ? { name: change.style.name, type: change.style.type } : {}),
      ...(change.type === 'STYLE_PROPERTY_CHANGE' ? { properties: [...change.properties] } : {}),
    })
  }
}

function followPage(): void {
  changeWatch.page?.off('nodechange', onNodeChange)
  changeWatch.page = figma.currentPage
  changeWatch.page.on('nodechange', onNodeChange)
}

/** The whole document at once — each change says which page it happened on. */
function onDocumentChange(event: DocumentChangeEvent): void {
  for (const change of event.documentChanges) {
    // Styles come through their own event, which is subscribed either way.
    if (change.type === 'STYLE_CREATE' || change.type === 'STYLE_DELETE' || change.type === 'STYLE_PROPERTY_CHANGE') continue
    const node = (change as { node?: SceneNode | RemovedNode }).node
    const alive = node && !('removed' in node && node.removed) ? (node as SceneNode) : null
    const page = alive ? pageOf(alive)?.name : undefined
    recordChange({
      origin: change.origin,
      kind: change.type,
      id: change.id,
      ...(page ? { page } : {}),
      ...(node ? { type: node.type } : {}),
      ...(alive ? { name: alive.name } : {}),
      ...('properties' in change && Array.isArray(change.properties) ? { properties: [...change.properties] as string[] } : {}),
    })
  }
}

async function watchChanges(wholeDocument: boolean): Promise<void> {
  if (changeWatch.on) return
  changeWatch.on = true
  changeWatch.document = wholeDocument
  if (wholeDocument) {
    // Under dynamic-page the document-wide event is refused until every page is loaded.
    await figma.loadAllPagesAsync()
    figma.on('documentchange', onDocumentChange)
  } else {
    followPage()
    figma.on('currentpagechange', followPage)
  }
  figma.on('stylechange', onStyleChange)
}

function unwatchChanges(): void {
  changeWatch.page?.off('nodechange', onNodeChange)
  changeWatch.page = null
  figma.off('currentpagechange', followPage)
  if (changeWatch.document) figma.off('documentchange', onDocumentChange)
  figma.off('stylechange', onStyleChange)
  changeWatch.on = false
  changeWatch.document = false
  changeWatch.log = []
}

/**
 * The nodes a Dev Mode command works on: the ids it was given, or what the designer has selected.
 *
 * Selection as the fallback is the point of these commands — a designer marks the frame they are
 * looking at and says "link this to the code", and an agent asked to do the same reaches the same
 * nodes without first asking which they are.
 */
async function nodesFrom(asked: unknown): Promise<SceneNode[]> {
  if (asked === undefined || asked === null) return [...figma.currentPage.selection]
  const ids = (Array.isArray(asked) ? asked : [asked]).map((id) => String(id))
  const nodes: SceneNode[] = []
  for (const id of ids) {
    const node = await figma.getNodeByIdAsync(id)
    if (!node || !('type' in node) || node.type === 'DOCUMENT') throw new Error(`no such node: ${id}`)
    nodes.push(node as SceneNode)
  }
  return nodes
}

interface DevLinkPlan {
  add: Array<{ url: string; name?: string }>
  edit: Array<{ url: string; newUrl?: string; name?: string }>
  remove: string[]
  problems: string[]
}

/** Read whole before anything is written, so a bad third entry does not leave two links behind. */
function planDevLinks(msg: { add?: unknown; edit?: unknown; remove?: unknown }): DevLinkPlan {
  const plan: DevLinkPlan = { add: [], edit: [], remove: [], problems: [] }
  const list = (value: unknown, where: string): unknown[] => {
    if (value === undefined) return []
    if (!Array.isArray(value)) {
      plan.problems.push(`${where} must be an array`)
      return []
    }
    return value
  }

  for (const [index, entry] of list(msg.add, 'add').entries()) {
    const one = entry as { url?: unknown; name?: unknown }
    const url = typeof one === 'string' ? one : typeof one?.url === 'string' ? one.url : null
    if (!url || url.trim() === '') plan.problems.push(`add[${index}] must be a URL or { url, name? }`)
    else plan.add.push({ url: url.trim(), ...(typeof one?.name === 'string' ? { name: one.name } : {}) })
  }

  for (const [index, entry] of list(msg.edit, 'edit').entries()) {
    const one = entry as { url?: unknown; newUrl?: unknown; name?: unknown }
    if (typeof one?.url !== 'string' || one.url.trim() === '') {
      plan.problems.push(`edit[${index}].url must name the link as it stands`)
      continue
    }
    if (typeof one.newUrl !== 'string' && typeof one.name !== 'string') {
      plan.problems.push(`edit[${index}] changes nothing — give a newUrl or a name`)
      continue
    }
    plan.edit.push({
      url: one.url.trim(),
      ...(typeof one.newUrl === 'string' ? { newUrl: one.newUrl.trim() } : {}),
      ...(typeof one.name === 'string' ? { name: one.name } : {}),
    })
  }

  for (const [index, entry] of list(msg.remove, 'remove').entries()) {
    if (typeof entry !== 'string' || entry.trim() === '') plan.problems.push(`remove[${index}] must be a URL`)
    else plan.remove.push(entry.trim())
  }

  if (plan.add.length + plan.edit.length + plan.remove.length === 0 && plan.problems.length === 0) {
    plan.problems.push('nothing to do — give add, edit or remove')
  }
  return plan
}

/** Refuses, naming the editor that can, before a Design-only constructor throws "not a function". */
function requireEditor(feature: string, what: string): void {
  const problem = editorProblem(feature, figma.editorType, what)
  if (problem) throw new Error(problem)
}

async function handleUiMessage(msg: PluginMessage): Promise<void> {
  switch (msg.type) {
    case 'get-ui-locale': {
      // @agent deny: private panel preference, not file content
      const locale = await nativeLocale.read(figma.clientStorage, msg.preferred)
      postToUi({ type: 'ui-locale', locale })
      break
    }
    case 'set-ui-locale': {
      // @agent deny: language is chosen by the designer in the panel
      if (msg.locale === 'ru' || msg.locale === 'en') await nativeLocale.select(figma.clientStorage, msg.locale)
      break
    }
    /* ---- design-tokens target ---- */
    case 'SCAN_TOKENS': {
      // @agent read: build the design-token package (tokens, DESIGN.md, component docs, and the file's own guidelines under guidelines/) and hand back the files
      // @agent cost: tokens in seconds; with component docs on, a freshly opened large file loads its pages first — up to ~90 s, then a partial COMPONENTS.md that names what is missing; the next export completes it. Pass timeoutMs 170000
      // @agent param docs: what goes into the documentation half — { componentDocs: write the per-component pages, componentPreviews: render a picture for each, previewBudgetMb: how many megabytes of pictures are allowed }. Omitted, the settings the designer saved decide; a field the file pins (docs.configure) always comes from the file
      // @agent param tokens: overrides for this one build — { includeLibraries: read the enabled libraries' variables too (slow, and the only way to export a theme this file consumes rather than owns), emitNative: also write the iOS asset catalogue, res/values-night, Tokens.swift and Tokens.kt }. Omitted, the saved settings decide
      try {
        const { artifacts, options } = await buildTokenPackage(msg)
        // The saved settings carry the bridge's shared key and the delivery endpoint's; an agent
        // building the package through plugin.call must not get them back, and the panel never
        // reads them from this reply.
        postToUi({
          type: 'TOKENS_RESULT',
          summary: artifacts.summary,
          files: artifacts.files,
          options: {
            ...options,
            agent: { ...options.agent, secret: '' },
            delivery: { ...options.delivery, secret: '' },
          },
        })
      } catch (err) {
        postToUi({ type: 'TOKENS_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'DOCS_TO_CANVAS': {
      // @agent write: lay a package's Markdown (DESIGN.md, COMPONENTS.md, ICONS.md, …) out on the canvas — one frame per document on the Docs page (FigJam: this board), refreshed in place when it is already there
      // @agent param files: the package as `{ 'DESIGN.md': 'markdown', 'previews/button.png': { base64 } }` — the Markdown at its root becomes frames, the images it references are drawn in. Omitted, the design-token package is built from the saved settings (as SCAN_TOKENS would) and its documents are placed
      try {
        const files = msg.files && Object.keys(msg.files).length > 0 ? msg.files : (await buildTokenPackage({})).artifacts.files
        const placed = await docsToCanvas(files)
        postToUi({ type: 'DOCS_PLACED', ...placed })
      } catch (err) {
        postToUi({ type: 'DOCS_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    /* ---- file mail ---- */
    // Every mail command is the designer's own hand: an agent has `inbox.*`, which sends and reads
    // as the agent. Reaching these through `plugin.call` would let an agent write as its person —
    // and approve a colleague's request on that person's behalf.
    case 'MAIL_REFRESH': {
      // @agent deny: the designer's mail panel — agents use inbox.list
      postMail()
      break
    }
    case 'MAIL_SEND': {
      // @agent deny: sends as the designer — agents use inbox.send
      // @agent param to: addresses — `*`, `user:<id>`, `agent:<id>`
      // @agent param text: the message, 8 kB at most
      // @agent param kind: note, request or reply
      // @agent param thread: the id of the message a reply answers
      // @agent param ttlHours: how long it lives, 1 hour to a week
      // @agent param attachSelection: link the layers selected now
      try {
        const nodes = msg.attachSelection ? figma.currentPage.selection.map((node) => ({ id: node.id, name: node.name })) : []
        sendMail({ to: msg.to, text: msg.text, kind: msg.kind, thread: msg.thread, ttlHours: msg.ttlHours, nodes }, 'user')
        postToUi({ type: 'MAIL_SENT' })
      } catch (err) {
        postToUi({ type: 'MAIL_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'MAIL_ACK': {
      // @agent deny: marks mail read for the designer — agents use inbox.ack
      // @agent param ids: the messages to mark read
      try {
        ackMail(msg.ids, 'user')
      } catch (err) {
        postToUi({ type: 'MAIL_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'MAIL_DECIDE': {
      // @agent deny: a person approving or declining a request is the one thing an agent must never do for them
      // @agent param id: the request being answered
      // @agent param decision: approved or declined
      // @agent param note: a word on why, 500 characters at most
      try {
        decideMail(msg.id, msg.decision, msg.note)
      } catch (err) {
        postToUi({ type: 'MAIL_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'MAIL_FOCUS': {
      // @agent deny: the mail panel's jump to a layer — agents use SCROLL_INTO_VIEW
      // @agent param nodeId: the layer a message links to
      const node = await figma.getNodeByIdAsync(msg.nodeId)
      if (!node || !('visible' in node)) {
        postToUi({ type: 'MAIL_ERROR', message: 'that layer is gone' })
        break
      }
      let page: BaseNode | null = node
      while (page && page.type !== 'PAGE') page = page.parent
      if (page && page.id !== figma.currentPage.id) await figma.setCurrentPageAsync(page as PageNode)
      figma.viewport.scrollAndZoomIntoView([node as SceneNode])
      try { figma.currentPage.selection = [node as SceneNode] } catch { /* stale */ }
      break
    }
    case 'DELIVER': {
      // @agent write: POST a built package to the configured delivery endpoint — it leaves this machine; with dryRun the receiver writes nothing and answers with the plan it would have applied
      // @agent param files: the package as `{ 'path/file.css': 'text' }`, or `{ base64 }` for bytes
      // @agent param dryRun: change nothing, just report the plan — omit to use the saved default
      try {
        const options = await loadExportOptions()
        const result = await deliverPackage(msg.files || {}, {
          endpoint: options.delivery.endpoint,
          secret: options.delivery.secret,
          target: options.delivery.target,
          route: options.delivery.route,
          dryRun: msg.dryRun ?? options.delivery.dryRun,
          onChange: false,
          onOpen: false,
        })
        postToUi({ type: 'DELIVERY_RESULT', ...result })
      } catch (err) {
        postToUi({ type: 'DELIVERY_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'GENERATE_TYPOGRAPHY': {
      // @agent write: create typography variables and bind text styles to them
      try {
        const report = await generateTypographyVariables(await loadExportOptions())
        figma.notify(
          nativeLocale.russian
            ? `Создано переменных: ${report.created} · привязано полей: ${report.bound}` + (report.failed ? ` · ошибок: ${report.failed}` : '')
            : `Created ${report.created} variables · bound ${report.bound} field(s)` + (report.failed ? ` · ${report.failed} failed` : ''))
        postToUi({ type: 'TYPOGRAPHY_GENERATED', report })
      } catch (err) {
        const message = String((err as Error)?.message || err)
        figma.notify((nativeLocale.russian ? 'Не удалось создать переменные: ' : 'Generate failed: ') + message)
        postToUi({ type: 'TYPOGRAPHY_ERROR', message })
      }
      break
    }

    /* ---- DS Tools target ---- */
    case 'PREVIEW_PALETTE': {
      // @agent read: recompute a palette from settings — pure maths, nothing is written
      // @agent param settings: PaletteSettings — anything unrecognised is REPLACED BY DEFAULTS, silently: send {} and you get the plugin's own palette back, not an error
      // Pure math, so it answers immediately — the UI redraws its preview on every edit.
      const settings = normalizePaletteSettings(msg.settings)
      postToUi({ type: 'PALETTE_PREVIEW', palette: generatePalette(settings), settings })
      break
    }
    case 'SUGGEST_SPECTRUM': {
      // @agent read: suggest a harmonious spectrum for the current settings
      // @agent param settings: PaletteSettings — unrecognised input is replaced by defaults rather than refused
      const settings = normalizePaletteSettings(msg.settings)
      postToUi({ type: 'SPECTRUM_SUGGESTED', spectrum: suggestHarmoniousSpectrum(settings) })
      break
    }
    case 'FIX_PALETTE': {
      // @agent write: apply one palette fix and store the corrected settings
      // @agent param fix: which repair to make — { kind: "anchor-step", spectrumId, step } to pin one ramp, or { kind: "reset-steps" | "rename-duplicates" | "split-dark-theme" }
      // @agent param settings: PaletteSettings — unrecognised input is replaced by defaults rather than refused
      const fix = normalizePaletteFix(msg.fix)
      if (!fix) {
        refuse(
          'FIX_PALETTE',
          'fix must be { kind: "anchor-step", spectrumId, step } or { kind: "reset-steps" | "rename-duplicates" | "split-dark-theme" }'
        )
        break
      }
      const settings = applyPaletteFix(normalizePaletteSettings(msg.settings), fix)
      await figma.clientStorage.setAsync(PALETTE_SETTINGS_KEY, settings)
      // Unlike a preview, this one carries settings the UI must adopt — the fix changed them.
      postToUi({ type: 'PALETTE_FIXED', palette: generatePalette(settings), settings })
      break
    }
    case 'SAVE_PALETTE_SETTINGS': {
      // @agent write: store palette settings in clientStorage
      // @agent param settings: PaletteSettings — unrecognised input is replaced by defaults rather than refused
      await figma.clientStorage.setAsync(PALETTE_SETTINGS_KEY, normalizePaletteSettings(msg.settings))
      break
    }
    case 'APPLY_PALETTE': {
      // @agent write: write a generated palette into the document as variables, theme roles and swatches
      // @agent param settings: PaletteSettings — unrecognised input is replaced by defaults rather than refused; check what PREVIEW_PALETTE answers before writing
      // @agent param applyOptions: which halves are written — { variables, theme, canvas, collectionName, themeCollectionName, splitDarkTheme: keep the dark theme as a companion collection instead of a second mode }
      try {
        const settings = normalizePaletteSettings(msg.settings)
        if (settings.spectra.length === 0) {
          throw new Error('the palette is empty — add at least one color before generating')
        }
        const options: PaletteApplyOptions = { ...DEFAULT_APPLY_OPTIONS, ...(msg.applyOptions ?? {}) }
        const report = await applyPalette(generatePalette(settings), options)
        await figma.clientStorage.setAsync(PALETTE_SETTINGS_KEY, settings)
        const parts: string[] = []
        if (options.variables) parts.push(nativeLocale.russian ? `Переменных создано: ${report.created} · обновлено: ${report.updated}` : `${report.created} new · ${report.updated} updated variables`)
        if (report.themeRoles) parts.push(nativeLocale.russian ? `Ролей темы: ${report.themeRoles}` : `${report.themeRoles} theme roles`)
        if (report.swatches) parts.push(nativeLocale.russian ? `Образцов: ${report.swatches}` : `${report.swatches} swatches`)
        figma.notify(parts.join(' · ') || (nativeLocale.russian ? 'Для генерации ничего не выбрано' : 'Nothing selected to generate'))
        postToUi({ type: 'PALETTE_APPLIED', report })
      } catch (err) {
        const message = String((err as Error)?.message || err)
        figma.notify((nativeLocale.russian ? 'Не удалось создать палитру: ' : 'Palette failed: ') + message)
        postToUi({ type: 'PALETTE_ERROR', message })
      }
      break
    }

    /* ---- DS Tools: color token remapping ---- */
    case 'REMAP_SOURCE_PREVIEW': {
      // @agent read: resolve generator, selection, or library colors so one can be chosen for an exact replacement
      // @agent param source: { kind: "generator", settings }, { kind: "selection" }, or { kind: "library", key }
      try {
        const resolved = await resolveRemapSource(msg.source)
        postToUi({
          type: 'REMAP_SOURCE_COLORS',
          colors: resolved.swatches.map((swatch) => ({
            name: swatch.name,
            hex: toHex(swatch.rgba),
            alpha: swatch.rgba.a,
          })),
          warnings: resolved.warnings,
        })
      } catch (err) {
        postToUi({ type: 'REMAP_SOURCE_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }

    case 'REMAP_DIRECT_PREVIEW': {
      // @agent read: find exact RGB matches for one color without building a palette migration
      // @agent param from: source color as #RRGGBB; alpha is ignored while matching
      // @agent param to: replacement color as #RRGGBB; every matched site's alpha is preserved
      // @agent param depth: "document", "page", or "tokens"
      try {
        const plan = await planDirectRemap(msg.from, msg.to, msg.depth ?? 'document')
        postToUi({
          type: 'REMAP_DIRECT_PLAN',
          ...remapPlanView(plan),
          canRevert: hasRemapSnapshot(),
          inventory: inventoryStamp(),
        })
      } catch (err) {
        postToUi({ type: 'REMAP_DIRECT_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_DIRECT_APPLY': {
      // @agent write: replace exact RGB matches in variables, styles, and/or loose canvas paints behind an undo snapshot
      // @agent param from: source color as #RRGGBB
      // @agent param to: replacement color as #RRGGBB
      // @agent param depth: "document", "page", or "tokens"
      // @agent param applyOptions: choose variables, styles, canvas, and document/page scope; names and bindings never change
      try {
        const plan = await planDirectRemap(msg.from, msg.to, msg.depth ?? 'document')
        const options: RemapApplyOptions = {
          ...DEFAULT_REMAP_APPLY_OPTIONS,
          ...(msg.applyOptions ?? {}),
          rename: false,
          bind: false,
        }
        const report = await applyRemap(plan, options, (label) =>
          postToUi({ type: 'REMAP_PROGRESS', label })
        )
        remapInventory = null
        figma.notify(
          [
            report.values ? (nativeLocale.russian ? `Значений: ${report.values}` : `${report.values} values`) : '',
            report.styles ? (nativeLocale.russian ? `Стилей: ${report.styles}` : `${report.styles} styles`) : '',
            report.paints ? (nativeLocale.russian ? `Заливок: ${report.paints}` : `${report.paints} painted places`) : '',
          ].filter(Boolean).join(' · ') || (nativeLocale.russian ? 'Нечего заменять' : 'Nothing to replace')
        )
        postToUi({ type: 'REMAP_DIRECT_APPLIED', report, canRevert: hasRemapSnapshot() })
      } catch (err) {
        const message = String((err as Error)?.message || err)
        figma.notify((nativeLocale.russian ? 'Не удалось заменить цвета: ' : 'Color replacement failed: ') + message, { error: true })
        postToUi({ type: 'REMAP_DIRECT_ERROR', message })
      }
      break
    }

    case 'REMAP_SCAN': {
      // @agent read: inventory every colour in the document — variables, styles, gradient stops, loose paints
      // @agent cost: one walk of the whole document — 12s over 200k nodes. The reading is then reused by every preview until a write invalidates it.
      // @agent param depth: how far the walk goes — "document" (default, the honest answer), "page", or "tokens" for variables and styles alone. The shallower ones exist for files where a full walk is too expensive
      try {
        const inventory = await readInventory(msg.depth ?? 'document')
        postToUi({
          type: 'REMAP_INVENTORY',
          stats: inventory.stats,
          modes: inventory.modes,
          sites: inventory.sites.length,
          adjacency: inventory.adjacency.length,
          warnings: inventory.warnings,
          canRevert: hasRemapSnapshot(),
          canRevertRebind: hasRebindSnapshot(),
          inventory: inventoryStamp(),
        })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_LIST_LIBRARIES': {
      // @agent read: list the published library collections a new palette could be read from
      const result = await listLibraryCollections()
      postToUi({ type: 'REMAP_LIBRARIES', collections: result.collections, warnings: result.warnings })
      break
    }
    case 'REMAP_PREVIEW': {
      // @agent read: build the old-to-new colour mapping and return the table, structurally matched
      // @agent param source: where the new palette comes from — { kind: "paste", text } for hexes or CSS, { kind: "library", key, mode? } for a published collection, { kind: "generator", settings }, or { kind: "selection" } to read the swatches on canvas
      // @agent param options: how the plan is built — { rename: rewrite primitive names onto their new family, separateAdjacent: move one of two colliding neighbours a step aside, legacyGroup: where a name a variable had to give up goes }
      // @agent param overrides: site id → forced "#RRGGBB", the rows a human changed in the approval table; the plan keeps them and marks them manual
      // @agent param excluded: site ids to leave out of the plan entirely — the rows nobody wants touched
      try {
        const { plan, palette } = await planRemap(msg.source, msg.options, msg.overrides, msg.excluded)
        postToUi({
          type: 'REMAP_PLAN',
          ...remapPlanView(plan),
          paletteSize: palette.length,
          inventory: inventoryStamp(),
        })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_APPLY': {
      // @agent write: write the mapping into the document (values, renames, styles, canvas paints) behind an undo snapshot
      // @agent param source: where the new palette comes from — { kind: "paste", text } for hexes or CSS, { kind: "library", key, mode? } for a published collection, { kind: "generator", settings }, or { kind: "selection" } to read the swatches on canvas
      // @agent param options: how the plan is built — { rename: rewrite primitive names onto their new family, separateAdjacent: move one of two colliding neighbours a step aside, legacyGroup: where a name a variable had to give up goes }
      // @agent param applyOptions: which halves of the write happen — { values, rename, styles, canvas, bind, scope: document|page|selection }; all true and the whole document by default
      // @agent param overrides: site id → forced "#RRGGBB", the rows a human changed in the approval table; the plan keeps them and marks them manual
      // @agent param excluded: site ids to leave out of the plan entirely — the rows nobody wants touched
      try {
        const { plan } = await planRemap(msg.source, msg.options, msg.overrides, msg.excluded)
        const options: RemapApplyOptions = { ...DEFAULT_REMAP_APPLY_OPTIONS, ...(msg.applyOptions ?? {}) }
        // Measured before the write, from the plan and the pairs the walk already found —
        // afterwards the old colors are gone and there is nothing left to compare against.
        const audit = remapInventory ? auditContrast(plan, remapInventory.adjacency) : { findings: [], checked: 0, improved: 0 }
        const report = await applyRemap(plan, options, (label) =>
          postToUi({ type: 'REMAP_PROGRESS', label })
        )
        // The document moved under the cached reading: usage counts and adjacency still hold,
        // but every value did not, so the next preview must scan again. A palette read off the
        // canvas is stale for the same reason; one read from a library or a paste is not.
        remapInventory = null
        figma.notify(
          [
            report.values ? (nativeLocale.russian ? `Значений: ${report.values}` : `${report.values} values`) : '',
            report.renamed ? (nativeLocale.russian ? `Переименовано: ${report.renamed}` : `${report.renamed} renamed`) : '',
            report.legacy ? (nativeLocale.russian ? `Перенесено в legacy/: ${report.legacy}` : `${report.legacy} parked in legacy/`) : '',
          ]
            .filter(Boolean)
            .join(' · ') || (nativeLocale.russian ? 'Нечего записывать' : 'Nothing to write')
        )
        postToUi({
          type: 'REMAP_APPLIED',
          report,
          audit: {
            checked: audit.checked,
            improved: audit.improved,
            findings: audit.findings.slice(0, 30).map(describeContrast),
            total: audit.findings.length,
          },
          canRevert: hasRemapSnapshot(),
        })
      } catch (err) {
        const message = String((err as Error)?.message || err)
        figma.notify((nativeLocale.russian ? 'Не удалось переназначить цвета: ' : 'Remap failed: ') + message, { error: true })
        postToUi({ type: 'REMAP_ERROR', message })
      }
      break
    }
    case 'REMAP_REVERT': {
      // @agent write: restore the values, names and paints the last remap replaced
      try {
        const report = await revertRemap((label) => postToUi({ type: 'REMAP_PROGRESS', label }))
        remapInventory = null
        figma.notify(
          nativeLocale.russian
            ? `Восстановлено значений: ${report.values}` + (report.names ? ` · имён: ${report.names}` : '')
            : `Reverted ${report.values} values` + (report.names ? ` and ${report.names} names` : ''))
        postToUi({ type: 'REMAP_REVERTED', report, canRevert: hasRemapSnapshot() })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_REBIND_PREVIEW':
      // A fall-through label has no body of its own, so its marker sits between the two, which
      // is exactly the span the extractor reads for it. The shared block below is the other's.
      // @agent read: count what a rebind onto the reference library would move — writes nothing
      // @agent param source: where the new palette comes from — { kind: "paste", text } for hexes or CSS, { kind: "library", key, mode? } for a published collection, { kind: "generator", settings }, or { kind: "selection" } to read the swatches on canvas
      // @agent param options: how the plan is built — { rename: rewrite primitive names onto their new family, separateAdjacent: move one of two colliding neighbours a step aside, legacyGroup: where a name a variable had to give up goes }
      // @agent param overrides: site id → forced "#RRGGBB", the rows a human changed in the approval table; the plan keeps them and marks them manual
      // @agent param excluded: site ids to leave out of the plan entirely — the rows nobody wants touched
      // @agent param scope: how much of the file is rebound — document (default), page, or selection
    case 'REMAP_REBIND_APPLY': {
      // @agent write: move the file's colour pointers onto the reference library
      // @agent param source: where the new palette comes from — { kind: "paste", text } for hexes or CSS, { kind: "library", key, mode? } for a published collection, { kind: "generator", settings }, or { kind: "selection" } to read the swatches on canvas
      // @agent param options: how the plan is built — { rename: rewrite primitive names onto their new family, separateAdjacent: move one of two colliding neighbours a step aside, legacyGroup: where a name a variable had to give up goes }
      // @agent param overrides: site id → forced "#RRGGBB", the rows a human changed in the approval table; the plan keeps them and marks them manual
      // @agent param excluded: site ids to leave out of the plan entirely — the rows nobody wants touched
      // @agent param scope: how much of the file is rebound — document (default), page, or selection
      try {
        if (msg.source.kind !== 'library') {
          throw new Error('rebinding needs the new palette read from a library — its variable keys are the destination')
        }
        const { plan } = await planRemap(msg.source, msg.options, msg.overrides, msg.excluded)
        const progress = (label: string) => postToUi({ type: 'REMAP_PROGRESS', label })
        const rebindOptions = { scope: msg.scope ?? 'document' }
        const report =
          msg.type === 'REMAP_REBIND_APPLY'
            ? await applyRebind(plan, rebindOptions, progress)
            : await previewRebind(plan, rebindOptions, progress)
        if (msg.type === 'REMAP_REBIND_APPLY') {
          // Bindings changed under the inventory's feet; the next Read starts clean.
          remapInventory = null
          figma.notify(
            nativeLocale.russian
              ? `Привязки обновлены: ${russianRebind(report.counts)}`
              : `Rebound: ${report.summary}`)
        }
        postToUi({
          type: msg.type === 'REMAP_REBIND_APPLY' ? 'REMAP_REBOUND' : 'REMAP_REBIND_PLAN',
          counts: report.counts,
          summary: report.summary,
          warnings: report.warnings,
          canRevertRebind: hasRebindSnapshot(),
        })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_REBIND_REVERT': {
      // @agent write: undo the last rebind
      try {
        const report = await revertRebind((label) => postToUi({ type: 'REMAP_PROGRESS', label }))
        remapInventory = null
        figma.notify(
          nativeLocale.russian
            ? `Изменения привязок отменены: ${russianRebind(report.counts)}`
            : `Rebind reverted: ${report.summary}`)
        postToUi({
          type: 'REMAP_REBIND_REVERTED',
          counts: report.counts,
          summary: report.summary,
          warnings: report.warnings,
          canRevertRebind: hasRebindSnapshot(),
        })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_BOARD': {
      // @agent write: draw the standardised old/new swatch board — from a palette, or from any mapping.json you supply
      // @agent param mapping: MappingFile — the mapping.json document REMAP_EXPORT_MAPPING writes; pass it instead of source to draw a correspondence computed anywhere
      // @agent param source: where the new palette comes from — { kind: "paste", text } for hexes or CSS, { kind: "library", key, mode? } for a published collection, { kind: "generator", settings }, or { kind: "selection" } to read the swatches on canvas
      // @agent param title: what the board is called on the canvas
      // @agent param options: how the plan is built — { rename: rewrite primitive names onto their new family, separateAdjacent: move one of two colliding neighbours a step aside, legacyGroup: where a name a variable had to give up goes }
      // @agent param overrides: site id → forced "#RRGGBB", the rows a human changed in the approval table; the plan keeps them and marks them manual
      // @agent param excluded: site ids to leave out of the plan entirely — the rows nobody wants touched
      try {
        // Two ways in, and they are not interchangeable: a palette makes the plugin compute the
        // correspondence with its own structural matcher, a mapping means somebody else already
        // did — an agent, a spreadsheet, a person — and the board is only the renderer. Naming
        // both would silently pick one.
        if ((msg.source === undefined) === (msg.mapping === undefined)) {
          throw new Error('pass either source (a palette to match against) or mapping (a mapping.json to draw), not both')
        }
        const fromMapping = msg.mapping !== undefined
        const plan = fromMapping
          ? planFromMappingFile(parseMappingFile(msg.mapping))
          : (await planRemap(msg.source!, msg.options, msg.overrides, msg.excluded)).plan
        postToUi({ type: 'REMAP_PROGRESS', label: 'drawing the board…' })
        const report = await drawRemapBoard(plan, { title: msg.title })
        figma.notify(
          nativeLocale.russian
            ? `${report.section}: ${report.rows ? `пар на странице: ${report.rows}` : 'перемещений нет'}`
            : report.rows ? `${report.section}: ${report.rows} pairs on this page` : `${report.section}: nothing moves`)
        postToUi({
          type: 'REMAP_BOARD_DRAWN',
          report,
          // A mapping-drawn board owes nothing to the inventory, and stamping it with a
          // leftover scan would be the exact confusion the stamp exists to prevent.
          ...(fromMapping ? { drawnFrom: 'mapping' } : { drawnFrom: 'palette', inventory: inventoryStamp() }),
        })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_UNPARK': {
      // @agent write: give back the names this plugin parked under legacy/
      try {
        const report = await unparkLegacyNames()
        remapInventory = null
        figma.notify(
          nativeLocale.russian
            ? report.restored ? `Восстановлено имён из legacy/: ${report.restored}` : 'Нет имён для восстановления'
            : report.restored ? `Restored ${report.restored} name(s) from legacy/` : 'Nothing of this plugin’s to restore'
        )
        postToUi({ type: 'REMAP_UNPARKED', report })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }
    case 'REMAP_EXPORT_MAPPING': {
      // @agent read: serialise the mapping as mapping.json or .csv for the repository side
      // @agent param source: where the new palette comes from — { kind: "paste", text } for hexes or CSS, { kind: "library", key, mode? } for a published collection, { kind: "generator", settings }, or { kind: "selection" } to read the swatches on canvas
      // @agent param options: how the plan is built — { rename: rewrite primitive names onto their new family, separateAdjacent: move one of two colliding neighbours a step aside, legacyGroup: where a name a variable had to give up goes }
      // @agent param format: "json" for the mapping document the rewriter reads, "csv" for a spreadsheet
      // @agent param overrides: site id → forced "#RRGGBB", the rows a human changed in the approval table; the plan keeps them and marks them manual
      // @agent param excluded: site ids to leave out of the plan entirely — the rows nobody wants touched
      try {
        const { plan } = await planRemap(msg.source, msg.options, msg.overrides, msg.excluded)
        const mapping = buildMappingFile(plan, { file: figma.root.name, palette: msg.source.kind })
        postToUi({
          type: 'REMAP_MAPPING',
          format: msg.format,
          name: msg.format === 'csv' ? 'mapping.csv' : 'mapping.json',
          content: msg.format === 'csv' ? toCsv(mapping) : JSON.stringify(mapping, null, 2),
        })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }

    case 'REMAP_REWRITE_FILES': {
      // @agent read: rewrite colours in supplied file contents off the same mapping — a pure transform
      // @agent param mode: names the theme when the mapping has several. WITHOUT IT a multi-theme mapping replaces nothing and says so only in warnings.
      // @agent param source: where the new palette comes from — { kind: "paste", text } for hexes or CSS, { kind: "library", key, mode? } for a published collection, { kind: "generator", settings }, or { kind: "selection" } to read the swatches on canvas
      // @agent param options: how the plan is built — { rename: rewrite primitive names onto their new family, separateAdjacent: move one of two colliding neighbours a step aside, legacyGroup: where a name a variable had to give up goes }
      // @agent param overrides: site id → forced "#RRGGBB", the rows a human changed in the approval table; the plan keeps them and marks them manual
      // @agent param excluded: site ids to leave out of the plan entirely — the rows nobody wants touched
      // @agent param files: [{ name, text }] — the file contents to rewrite. Nothing is read from disk and nothing is written back; the rewritten text comes back in the reply
      // @agent param snap: how far a literal may be from a token colour and still count as it, on the ΔE scale — 2 by default, 0 for exact matches only
      // @agent param byName: also rewrite declarations whose key is a token name, whatever value they hold
      try {
        const { plan } = await planRemap(msg.source, msg.options, msg.overrides, msg.excluded)
        const mapping = buildMappingFile(plan, { file: figma.root.name, palette: msg.source.kind })
        const settings = { snap: msg.snap ?? 2, byName: msg.byName ?? false, mode: msg.mode ?? null }

        let replaced = 0
        let untouched = 0
        const warnings = new Set<string>()
        const files = msg.files.map((file) => {
          const result = rewriteColors(file.text, mapping, settings)
          replaced += result.replacements.length
          untouched += result.untouched
          for (const warning of result.warnings) warnings.add(warning)
          return {
            name: file.name,
            text: result.text,
            changed: result.replacements.length,
            // Enough for a report a human reads, not the whole edit list for a big file.
            lines: result.replacements
              .slice(0, 40)
              .map((entry) => `${file.name}:${entry.line}:${entry.column}  ${entry.from} → ${entry.to}` +
                (entry.snapped ? '  [snapped]' : '') + (entry.via === 'name' ? '  [by name]' : '')),
          }
        })

        postToUi({
          type: 'REMAP_REWRITTEN',
          files,
          replaced,
          untouched,
          warnings: [...warnings],
        })
      } catch (err) {
        postToUi({ type: 'REMAP_ERROR', message: String((err as Error)?.message || err) })
      }
      break
    }

    /* ---- shared ---- */
    case 'LIST_VARIABLE_COLLECTIONS': {
      // @agent read: local variable collections for the settings table, plus whether this file has only single-mode collections
      const collections = await figma.variables.getLocalVariableCollectionsAsync()
      const state = singleModeCollectionState(collections.map((collection) => ({
        id: collection.id,
        name: collection.name,
        defaultModeId: collection.defaultModeId,
        modes: collection.modes.map((mode) => ({ modeId: mode.modeId, name: mode.name })),
      })))
      // `all` feeds the Collection roles list, which needs every collection — a breakpoint
      // collection has several modes and is exactly the one the theme table leaves out.
      const all = collections.map((collection) => ({ name: collection.name, modes: collection.modes.length }))
      postToUi({ type: 'VARIABLE_COLLECTIONS', ...state, all })
      break
    }
    case 'THEME_AXES_PREVIEW': {
      // @agent read: what a theme axes setting would ship — the file's collections and modes, every cell of the grid and how it was filled, the problems, the html to set and the stylesheet's blocks — without saving anything
      // @agent param tokens: the token settings to preview with, over the saved ones — { themeAxes: the string or the picker's { axes, cells?, sameAs? } object, collectionRoles, slugThemes, themeAttribute }
      // @agent param detect: also suggest a starting setup read off the file (product collections, a grid of mode names, or one attribute)
      try {
        const saved = await loadExportOptions()
        const options = { ...saved, tokens: { ...saved.tokens, ...(msg.tokens ?? {}) } }
        const preview = previewThemeAxes(await readLocalVariables(), { ...tokenEmitOptionsFrom(options, readRenameMap()), detect: msg.detect === true })
        // Who can change it here: Dev Mode cannot write the document (a Dev seat, or a Full seat in
        // Dev Mode), and a file that pins its token settings overrides each person's own.
        const pinned = readFileTokenConfig()
        const access = { editable: figma.editorType !== 'dev', filePins: Boolean(pinned), pinnedAxes: Boolean(pinned && pinned.themeAxes) }
        postToUi({ type: 'THEME_AXES_PREVIEW_RESULT', preview, access })
      } catch (err) {
        postToUi({ type: 'THEME_AXES_PREVIEW_RESULT', error: String((err as Error)?.message || err) })
      }
      break
    }
    case 'TOKENS_MAPPING': {
      // @agent read: the Tokens settings screen — the attributes code switches on (any names: data-product, data-theme, data-brand…) and the file data each value is bound to (collections, columns, or a marker in the token names), the role of every other collection, one collection as Figma shows it with every token's name in code and, for a collection on top of the base one, whether each token overrides, repeats or takes the base's value, and what the export ships — the mapping in force (pinned in the file, else read off its older settings, else suggested), nothing saved
      // @agent param collection: the collection to show as a table, by name
      // @agent param mapping: a mapping to preview instead of the one in force — { version: 1, attributes: [{ name, from: collections|columns|names, values: [{ value, collections?, columns?, marker?, base?, sameAs? }], shared?, collections?, nested? }], collections?: { Name: palette|breakpoints|export|skip } }
      // @agent param suggest: preview the mapping suggested from how the file is set up, instead of the one in force
      // @agent param file: one of the shipped files the answer lists (tokens.css, base.module.css, dark.module.css…), whose text to include
      // @agent param request: echoed back, so a panel can drop an answer to a request it has since replaced
      try {
        postToUi({ type: 'TOKENS_MAPPING_RESULT', request: msg.request, ...(await mappingAnswer(msg.collection, msg.mapping, msg.suggest === true, typeof msg.file === 'string' ? msg.file : undefined)) })
      } catch (err) {
        postToUi({ type: 'TOKENS_MAPPING_RESULT', request: msg.request, error: String((err as Error)?.message || err) })
      }
      break
    }
    case 'TOKENS_MAPPING_SET': {
      // @agent write: pin how this file's variables become code — the attributes, the file data each value is bound to, and the role of every other collection — stored in the file, so everyone who exports it, in the panel, Dev Mode or through an agent, gets the same package; replaces the older collection roles, theme axes and structure
      // @agent param mapping: the mapping to pin, in the shape TOKENS_MAPPING answers with
      // @agent param collection: the collection to show in the answer
      // @agent param file: one of the shipped files the answer lists, whose text to include
      // @agent param request: echoed back, so a panel can drop an answer to a request it has since replaced
      try {
        const { mapping, problems } = normalizeMapping(msg.mapping)
        if (!mapping || problems.length > 0) throw new Error(`nothing was saved: ${problems.join('; ') || 'no mapping'}`)
        const missing = mappingFileProblems(await readLocalVariables(), mapping)
        if (missing.length > 0) throw new Error(`nothing was saved: ${missing.join('; ')}`)
        const next = withMapping(readFileTokenConfig(), mapping)
        try {
          writeFileTokenConfig(next)
        } catch (err) {
          throw new Error(`the file is read-only here (Dev Mode or view access) — an editor has to save the mapping: ${String((err as Error)?.message || err)}`)
        }
        const stored = readFileTokenConfig()
        const answer = await mappingAnswer(msg.collection, undefined, false, typeof msg.file === 'string' ? msg.file : undefined)
        postToUi({
          type: 'TOKENS_MAPPING_RESULT',
          request: msg.request,
          saved: true,
          verified: JSON.stringify(stored?.mapping) === JSON.stringify(mapping),
          // The panel's other token settings read the file's config too: hand it back in full.
          tokens: (await loadExportOptions()).tokens,
          ...answer,
        })
      } catch (err) {
        postToUi({ type: 'TOKENS_MAPPING_RESULT', request: msg.request, error: String((err as Error)?.message || err) })
      }
      break
    }
    case 'READ_VARIABLES': {
      // @agent read: the raw variable snapshot: collections, modes, values, aliases
      // @agent cost: imports every variable of every enabled library one at a time — 80-90s on a large file. SCAN_TOKENS answers from the local graph in under a second.
      const data = await readAllVariables()
      postToUi({ type: 'VARIABLES_SNAPSHOT', data })
      break
    }
    case 'EMIT_TOKENS': {
      // @agent read: emit tokens.json / tokens.css / _tokens.scss from the current variables
      // @agent cost: same library import as READ_VARIABLES — 80-90s on a large file
      const options = await loadExportOptions()
      const snapshot = await readAllVariables({ collectionMerges: options.themeMerges.groups })
      const css = emitTokenArtifacts(snapshot, tokenEmitOptionsFrom(options, readRenameMap())).css
      postToUi({ type: 'TOKENS_CSS', css })
      break
    }
    case 'SYNC_BREAKPOINT_FRAMES': {
      // @agent write: resize page frames whose names carry a breakpoint to that breakpoint width
      const snapshot = await readAllVariables()
      const breakpointTokens = extractBreakpointTokens(snapshot)
      const namedWidths = { desktop: 1280, tablet: 768, mobile: 375, ...Object.fromEntries(breakpointTokens) }
      let resized = 0
      for (const node of figma.currentPage.children) {
        if (node.type !== 'FRAME') continue
        const parsed = parseBreakpointName(node.name, namedWidths)
        if (!parsed) continue
        if (parsed.width !== node.width) {
          node.resize(parsed.width, node.height)
          resized++
        }
      }
      postToUi({ type: 'BREAKPOINT_FRAMES_SYNCED', resized, tokens: Object.fromEntries(breakpointTokens) })
      break
    }
    case 'GENERATE_BREAKPOINT_COLLECTION': {
      // @agent write: create the breakpoint variable collection
      // @agent param breakpoints: { name: width } — e.g. { mobile: 375, tablet: 768, desktop: 1440 }. One mode per entry
      try {
        const result = await generateBreakpointCollection(msg.breakpoints)
        postToUi({ type: 'BREAKPOINT_COLLECTION_GENERATED', ...result })
      } catch (err) {
        postToUi({
          type: 'BREAKPOINT_COLLECTION_ERROR',
          message: err instanceof Error ? err.message : String(err),
        })
      }
      break
    }

    /* ---- django target ---- */
    case 'EMIT_DJANGO': {
      // @agent read: render the scope as one Django template plus its CSS
      // @agent param cssFile: the name the stylesheet is written and linked as, e.g. "tokens.css"
      // @agent param scope: what is read — { mode: "page" }, { mode: "selection" }, or { mode: "frame", frameId } for one frame and everything under it
      // @agent cost: reads the scope — the variables it needs are the ones the scope binds, not the library
      const roots = await rootsForScope(msg.scope)
      requireNonEmptyScope('EMIT_DJANGO', roots, msg.scope)
      const [irNodes, sceneNodesById] = await Promise.all([
        Promise.all(roots.map((root) => serializeNode(root))),
        indexSceneNodes(roots),
      ])
      const nodes = irNodes.filter((node): node is IrNode => node !== null)
      const variableNamesById = await variableNamesForScope(sceneNodesById.values())
      await annotateVectorLeaves(nodes, sceneNodesById as unknown as ReadonlyMap<string, AssetSourceNode>)
      const { html, css } = await emitDjango(nodes, sceneNodesById, variableNamesById, { cssFile: msg.cssFile })
      postToUi({ type: 'DJANGO_TEMPLATE', html, css })
      break
    }
    case 'EMIT_REACT': {
      // @agent read: render the scope as a React repository — a component per Figma component, the screen that uses them, tokens as CSS variables, the data as props with a mock, the copy in a locale
      // @agent param scope: what is read — { mode: "page" }, { mode: "selection" }, or { mode: "frame", frameId } for one frame and everything under it
      // @agent param name: what the screen component is called; without it, the frame's own name
      // @agent param pageId: render a whole PAGE OF COMPONENTS as the library instead of a screen — every variant set becomes one typed component with a class per variant, which is also where the hover and pressed states live
      // @agent param limit: how many component sets to take from that page, largest first; a page of 256-variant inputs is not something to emit by accident
      // @agent param components: component or component-set ids that come out alongside the screen — how you take the two icons a screen needs without emitting a page of four hundred
      // @agent param libraryComponents: whether the design-system components the screen instantiates are read out of the library file and emitted too — true by default, false to leave them as imports for a package you already have in code
      // @agent param pages: page ids whose components come out ALONGSIDE the screen — the screen then imports the real component, with every variant and every state, instead of one built from the single instance it happened to hold
      // @agent param codeLayer: true packs the project for a Figma code layer — the four .figma/make scripts (named in `executables`, which must be chmod 755), a dev server on Figma's $PORT, src/App.tsx, no Code Connect files — ready to archive and import with Figma's MCP send_code_to_figma
      // @agent param fileUrl: the design file's Figma URL (or bare key) — what the Code Connect templates link to when this plugin cannot read figma.fileKey, which is everywhere except a private Organization plugin
      // @agent cost: reads the scope and every variable, like the Django emitter — narrow the scope to a frame
      try {
        // A page of components is a different shape from a screen, and it is asked for by naming
        // the page: a library is not something to produce by accident on the way to a screen.
        let roots: readonly SceneNode[]
        if (msg.pageId) {
          const page = await figma.getNodeByIdAsync(msg.pageId)
          if (!page || page.type !== 'PAGE') {
            refuse('EMIT_REACT', `no page with id ${msg.pageId}`)
            break
          }
          await (page as PageNode).loadAsync()
          const sets = componentsOn(page as PageNode)
          roots = typeof msg.limit === 'number' ? sets.slice(0, Math.max(1, msg.limit)) : sets
          if (roots.length === 0) {
            refuse('EMIT_REACT', `"${(page as PageNode).name}" holds no components`)
            break
          }
        } else {
          roots = await rootsForScope(msg.scope)
        }

        const [irNodes, sceneNodesById, tokens] = await Promise.all([
          Promise.all(roots.map((root) => serializeNode(root))),
          indexSceneNodes(roots),
          variableNamesForExport(),
        ])
        const nodes = irNodes.filter((node): node is IrNode => node !== null)
        if (nodes.length === 0) {
          refuse('EMIT_REACT', 'nothing in that scope to render')
          break
        }
        // The names of what this scope binds, resolved by id like the Django emitter does — so a
        // library read that ran out of time costs the tokens table, never a `var(--token)` on screen.
        const variableNamesById = new Map([...(await variableNamesForScope(sceneNodesById.values())), ...tokens.names])
        await annotateVectorLeaves(nodes, sceneNodesById as unknown as ReadonlyMap<string, AssetSourceNode>)
        // The library the screen leans on, emitted first: its components are the real ones, with
        // every variant and every state, and the screen then imports them rather than building a
        // lookalike out of the one instance it happened to hold.
        const alongside = Array.isArray(msg.pages) ? msg.pages.map((one) => String(one)) : []
        let library: ReactOutput = { files: {}, names: new Map(), gaps: [], props: new Map() }
        const alongsideRoots: SceneNode[] = []

        // Named components, without their page. The icons page holds four hundred of them and a
        // screen needs two; emitting the page to reach the two took longer than the channel waits.
        const named = Array.isArray(msg.components) ? msg.components.map((one) => String(one)) : []
        if (named.length > 0) {
          const picked: SceneNode[] = []
          for (const id of named) {
            const node = await figma.getNodeByIdAsync(id)
            if (!node || (node.type !== 'COMPONENT' && node.type !== 'COMPONENT_SET')) {
              refuse('EMIT_REACT', `${id} is not a component or a component set`)
              picked.length = 0
              break
            }
            // A variant on its own is not a component: its set is what a screen instantiates.
            picked.push((node.parent?.type === 'COMPONENT_SET' ? node.parent : node) as SceneNode)
          }
          if (picked.length > 0) {
            const built = (await Promise.all(picked.map((one) => serializeNode(one)))).filter(
              (node): node is IrNode => node !== null
            )
            const index = await indexSceneNodes(picked)
            await annotateVectorLeaves(built, index as unknown as ReadonlyMap<string, AssetSourceNode>)
            const one = await emitLibrary(built, index, variableNamesById, {
              motionByNodeId: motionUnder(picked),
              assetsByNodeId: await vectorsUnder(built),
              componentNamesById: library.names,
            })
            library = {
              files: { ...library.files, ...one.files },
              gaps: [...library.gaps, ...one.gaps],
              props: new Map([...library.props, ...one.props]),
              names: new Map([...library.names, ...one.names]),
            }
            alongsideRoots.push(...picked)
          }
        }

        for (const pageId of alongside) {
          const page = await figma.getNodeByIdAsync(pageId)
          if (!page || page.type !== 'PAGE') {
            refuse('EMIT_REACT', `no page with id ${pageId}`)
            break
          }
          await (page as PageNode).loadAsync()
          const sets = componentsOn(page as PageNode)
          const built = (await Promise.all(sets.map((set) => serializeNode(set)))).filter(
            (node): node is IrNode => node !== null
          )
          if (built.length === 0) continue
          const index = await indexSceneNodes(sets)
          await annotateVectorLeaves(built, index as unknown as ReadonlyMap<string, AssetSourceNode>)
          const one = await emitLibrary(built, index, variableNamesById, {
            motionByNodeId: motionUnder(sets),
            assetsByNodeId: await vectorsUnder(built),
            componentNamesById: library.names,
          })
          library = {
            files: { ...library.files, ...one.files },
            gaps: [...library.gaps, ...one.gaps],
            props: new Map([...library.props, ...one.props]),
            names: new Map([...library.names, ...one.names]),
          }
          alongsideRoots.push(...sets)
        }

        // The design-system components the screen actually instantiates, read out of the library
        // file itself. Off by asking for it: a screen leaning on a 144-variant set pays for all
        // 144, and a developer who has that package in code would rather keep the import.
        if (msg.libraryComponents !== false) {
          // A library component holds library components: the payment tile came back needing
          // four, and those four needed four more. Discovery goes round until nothing new turns
          // up, and the emission then runs deepest-first — a component has to know what its own
          // children answer to before it can be told what to pass them.
          const seen = new Set<string>()
          const layers: LibraryMaster[][] = []
          let frontier: SceneNode[] = [...roots, ...alongsideRoots]
          for (let round = 0; round < 6 && frontier.length > 0; round++) {
            const found = (await readableMasters(frontier)).filter(
              (one) =>
                !seen.has(one.owner.id) &&
                !(`src/components/${reactComponentName(one.owner.name)}.tsx` in library.files)
            )
            for (const one of found) seen.add(one.owner.id)
            if (found.length === 0) break
            layers.push(found)
            frontier = found.map((one) => one.owner)
          }
          const masters = layers.reverse().flat()
          if (masters.length > 0) {
            const built: IrNode[] = []
            const indexed: SceneNode[] = []
            const trims: string[] = []
            for (const master of masters) {
              const kids = 'children' in master.owner ? (master.owner as SceneNode & ChildrenMixin).children : []
              const whole =
                master.owner.type !== 'COMPONENT_SET' ||
                kids.length <= WHOLE_SET_UP_TO ||
                master.used.size >= kids.length
              if (whole) {
                const one = await serializeNode(master.owner)
                if (one) built.push(one)
                indexed.push(master.owner)
                continue
              }
              // The set at the size it is used: the same set of variants, minus the ones nothing
              // in this design ever asked for.
              const parts = (await Promise.all([...master.used.values()].map((one) => serializeNode(one)))).filter(
                (node): node is IrNode => node !== null
              )
              if (parts.length === 0) continue
              built.push({
                ...(parts[0] as IrNode),
                id: master.owner.id,
                name: master.owner.name,
                type: 'container',
                // A set, not a component: the emitter tells them apart by this, and inheriting a
                // variant's definition here would make the set look like one of its own variants.
                component: null,
                children: parts,
              } as IrNode)
              indexed.push(...master.used.values())
              trims.push(
                `${reactComponentName(master.owner.name)} has ${kids.length} variants and this design uses ` +
                  `${master.used.size} — only those were emitted; export that set on its own for the rest`
              )
            }
            const index = await indexSceneNodes(indexed)
            await annotateVectorLeaves(built, index as unknown as ReadonlyMap<string, AssetSourceNode>)
            const one = await emitLibrary(built, index, variableNamesById, {
              motionByNodeId: motionUnder(indexed),
              assetsByNodeId: await vectorsUnder(built),
              libraryProps: library.props,
              componentNamesById: library.names,
            })
            library = {
              files: { ...library.files, ...one.files },
              gaps: [
                ...library.gaps,
                ...one.gaps,
                ...trims,
                ...masters.map(
                  (master) =>
                    `${reactComponentName(master.owner.name)} was read out of the design-system library rather than` +
                    ' this file — swap the import for your own package when you have one'
                ),
              ],
              props: new Map([...library.props, ...one.props]),
              names: new Map([...library.names, ...one.names]),
            }
            alongsideRoots.push(...indexed)
          }
        }

        const options = {
          name: msg.name,
          motionByNodeId: motionUnder(roots),
          assetsByNodeId: await vectorsUnder(nodes),
          // Names the screen must not rebuild: the library already has them, better.
          libraryProps: library.props,
          componentNamesById: library.names,
          tokensCss: tokens.css,
          // Code Connect addresses a node by URL, and the key in it comes from the document when
          // the plugin is granted `figma.fileKey`, else from the URL the caller passed — never
          // guessed, because a template published against the wrong file maps nothing.
          fileKey: figma.fileKey ?? fileKeyFrom(msg.fileUrl) ?? undefined,
          fileName: figma.root.name,
          // By master, not by name: the library emitted these exact components, and a screen
          // holding a DIFFERENT component of the same name must still build its own.
          fromLibrary: new Set([
            ...library.names.keys(),
            ...Object.keys(library.files)
              .filter((path) => path.startsWith('src/components/') && path.endsWith('.tsx'))
              .map((path) => path.slice('src/components/'.length, -'.tsx'.length)),
          ]),
        }
        const emitted = msg.pageId
          ? await emitLibrary(nodes, sceneNodesById, variableNamesById, options)
          : await emitReact(nodes, sceneNodesById, variableNamesById, options)
        const files = { ...library.files, ...emitted.files }
        // Once, over everything: a component the screen imports may well have come from the
        // library, and each emitter asking on its own could only ever see half the answer.
        // Everything that was emitted, not only the screen: a component from a page carries
        // instances of its own, and one of them was a library component the gap then told a
        // developer to go and find a page for.
        const gaps = [
          ...new Set([
            ...tokens.gaps,
            ...library.gaps,
            ...emitted.gaps,
            ...missingImports(files, await remoteComponents([...roots, ...alongsideRoots])),
          ]),
        ]
        // Packed for a Figma code layer: the same project plus the scripts Figma's importer runs.
        const project = msg.codeLayer === true ? asCodeLayer(files) : files
        postToUi({
          type: 'REACT_PROJECT',
          files: project,
          gaps,
          count: Object.keys(project).length,
          ...(msg.codeLayer === true ? { executables: CODE_LAYER_EXECUTABLES } : {}),
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'EMIT_REACT', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'EMIT_DJANGO_PROJECT': {
      // @agent read: render the scope as a multi-page Django project and plan the regeneration
      // @agent param cssFile: the name the stylesheet is written and linked as, e.g. "tokens.css"
      // @agent param scope: what is read — { mode: "page" }, { mode: "selection" }, or { mode: "frame", frameId } for one frame and everything under it
      // @agent param existingFiles: what the repository already holds, as { path: contents } — the plan compares against it and reports what would change rather than overwriting blindly
      // @agent cost: reads the scope; the full token snapshot is paid only when tokens are emitted
      const roots = await rootsForScope(msg.scope)
      requireNonEmptyScope('EMIT_DJANGO_PROJECT', roots, msg.scope)
      const [irNodes, sceneNodesById] = await Promise.all([
        Promise.all(roots.map((root) => serializeNode(root))),
        indexSceneNodes(roots),
      ])
      const pageRoots = irNodes.filter((node): node is IrContainerNode => node !== null && node.type === 'container')
      // Names only, resolved from the ids this scope actually binds: the library import behind
      // `readAllVariables` costs a minute per export and answers the same question for thousands
      // of variables no layer here touches (see targets/django/variable-names.ts).
      const variableNamesById = await variableNamesForScope(sceneNodesById.values())
      await annotateVectorLeaves(pageRoots, sceneNodesById as unknown as ReadonlyMap<string, AssetSourceNode>)
      await addReactionDestinationsToScene(pageRoots, sceneNodesById)

      const previewOptions = await loadExportOptions()
      const tokensOn = previewOptions.modules.tokens
      const previewThemeSets =
        previewOptions.targetOptions.framework === 'bootstrap' && previewOptions.targetOptions.bootstrapFidelity === 'theme'
          ? await collectThemableSets(sceneNodesById)
          : undefined
      // The breakpoint collection lives in this file, and only the token artifacts below need the
      // library — so the expensive snapshot is read only when they are actually emitted.
      const snapshot = tokensOn
        ? await readAllVariables({ collectionMerges: previewOptions.themeMerges.groups })
        : await readLocalVariables()
      const previewBreakpointTokens = extractBreakpointTokens(snapshot)
      const { baseHtml, pages, partials, css, interactionsCss, interactionsJs, themeCss, transitionsCss, transitionsJs, fileNodeIds } = await emitDjangoProject(
        pageRoots, sceneNodesById, variableNamesById,
        {
          cssFile: msg.cssFile,
          tokensCssFile: tokensOn ? 'css/tokens.css' : null,
          framework: frameworkLinksFrom(previewOptions, tokensOn),
          themeSets: previewThemeSets,
          breakpointTokens: previewBreakpointTokens,
        }
      )

      // Assets belong in the same preview plan as generated text so a binary replacement is never
      // approved invisibly. Marker merging only applies to text; asset node ids are unused.
      const regenAssets = await collectExportAssets(
        pageRoots,
        sceneNodesById as unknown as ReadonlyMap<string, AssetSourceNode>,
        (hash) => figma.getImageByHash(hash)
      )
      const freshFiles = new Map<string, FreshFile>(
        Object.entries({ 'base.html': baseHtml, ...pages, ...partials }).map(([path, content]) => [
          path, { nodeId: fileNodeIds[path], content },
        ])
      )
      for (const asset of regenAssets) {
        freshFiles.set(`static/img/${asset.filename}`, { nodeId: '', content: asset.content })
      }
      const existingFiles = new Map(Object.entries(msg.existingFiles ?? {}))
      const plan = planRegeneration(existingFiles, freshFiles)

      let tokensCss: string | undefined
      let bootstrapTokensCss: string | undefined
      if (tokensOn) {
        const tokenEmitOptions = tokenEmitOptionsFrom(previewOptions, readRenameMap())
        const tokenArtifacts = emitTokenArtifacts(snapshot, tokenEmitOptions)
        tokensCss = tokenArtifacts.css
        if (previewOptions.targetOptions.framework === 'bootstrap') {
          const bootstrap = emitBootstrapArtifacts(
            tokenArtifacts.source,
            { ordered: tokenArtifacts.themes, defaultTheme: tokenArtifacts.defaultTheme },
            { themeAttribute: tokenEmitOptions.themeAttribute }
          )
          if (bootstrap.css) bootstrapTokensCss = bootstrap.css
        }
      }
      const staticFiles = buildRegenStaticFiles({
        interactionsCss,
        interactionsJs,
        tokensCss,
        bootstrapTokensCss,
        themeCss,
        transitionsCss,
        transitionsJs,
        assets: regenAssets,
      })

      postToUi({ type: 'DJANGO_PROJECT_PLAN', css, cssFile: msg.cssFile, plan, staticFiles })
      break
    }
    case 'SCAN': {
      // @agent read: index the scope: frames, text nodes, lint findings, video assets
      // @agent param scope: what is read — { mode: "page" }, { mode: "selection" }, or { mode: "frame", frameId } for one frame and everything under it
      // @agent param lintMaxDepth: how deep the lint walk goes under each root — deeper finds more and costs more
      const roots = await rootsForScope(msg.scope)
      const index = await indexSceneNodes(roots)
      lastScanIndex = index

      const frames = figma.currentPage.children
        .filter((node): node is FrameNode => node.type === 'FRAME')
        .map((node) => ({ id: node.id, name: node.name }))
      const textNodes: Array<{ id: string; name: string; characters: string }> = []
      for (const node of index.values()) {
        if (node.type !== 'TEXT') continue
        textNodes.push({ id: node.id, name: node.name, characters: node.characters })
        if (textNodes.length % 200 === 0) await checkpoint()
      }
      // The UI sends its live value to dodge the save/scan message race; stored options cover
      // scans triggered before the UI's options arrive (e.g. the relaunch path).
      const lintMaxDepth =
        typeof msg.lintMaxDepth === 'number'
          ? msg.lintMaxDepth
          : (await loadExportOptions()).lint.maxNestingDepth
      const lint: LintFinding[] = await lintScopeAsync(roots, { maxNestingDepth: lintMaxDepth })
      await annotateUnfixableFindings(lint, index)

      const videoAssets: Array<{ nodeId: string; name: string; assetSrc: string }> = []
      for (const node of index.values()) {
        const fills = 'fills' in node ? node.fills : undefined
        if (Array.isArray(fills) && fills.some((f) => f.type === 'VIDEO' && f.visible !== false)) {
          videoAssets.push({ nodeId: node.id, name: node.name, assetSrc: `img/${videoFilename(node.id, node.name)}` })
        }
      }

      postToUi({ type: 'SCAN_RESULT', frames, textNodes, lint, nodeCount: index.size, videoAssets })
      postSelectionToUi()
      break
    }
    case 'SCAN_TOP': {
      // @agent read: the page top-level frames, cheaply
      const frames = figma.currentPage.children
        .filter((node): node is FrameNode => node.type === 'FRAME')
        .map((node) => ({ id: node.id, name: node.name }))
      postToUi({
        type: 'SCAN_TOP_RESULT',
        frames,
        topLevelCount: figma.currentPage.children.length,
        relaunch: isRelaunch,
      })
      postSelectionToUi()
      break
    }
    case 'SCROLL_INTO_VIEW': {
      // @agent read: scroll the designer to a node — viewport only, the document is untouched
      // @agent param nodeId: the node to bring into view
      const node = lastScanIndex.get(msg.nodeId) ?? (await figma.getNodeByIdAsync(msg.nodeId))
      if (!node || !('visible' in node)) {
        refuse('SCROLL_INTO_VIEW', `no scene node with id ${msg.nodeId} — it may have been removed, or live on a page this session has not loaded`)
        break
      }
      const target = node as SceneNode
      figma.viewport.scrollAndZoomIntoView([target])
      try { figma.currentPage.selection = [target] } catch { /* stale */ }
      // Answers now: "the viewport moved" and "there was something to move to" are different
      // facts, and only one of them used to be observable — by looking at the screen.
      postToUi({ type: 'FOCUSED', nodeId: target.id, name: target.name, nodeType: target.type })
      break
    }
    case 'FIX_LINT': {
      // @agent write: apply the linter fixes named in findings
      // @agent param findings: [{ nodeId, rule }] — the findings to repair, named the way SCAN reported them. Only the fixable rules are accepted
      figma.commitUndo()
      const total = msg.findings.length
      const results: LintFixResult[] = []
      const progress = (label?: string) =>
        postToUi({ type: 'LINT_FIX_PROGRESS', done: results.length, total, label })
      const ctx = await buildFixContext(progress)
      // The UI stays on "Fixing…" until LINT_FIX_RESULT arrives — post it no matter what, or a
      // single unexpected throw leaves the plugin visibly stuck forever.
      try {
        for (const request of msg.findings) {
          // An earlier fix in this batch may have removed the cached node (detachInstance mints
          // new ids; unwrap deletes wrappers) — a removed node throws on every property access.
          const cached = lastScanIndex.get(request.nodeId)
          const node =
            cached && !cached.removed
              ? cached
              : ((await figma.getNodeByIdAsync(request.nodeId).catch(() => null)) as SceneNode | null)
          if (!node || node.removed) {
            results.push({
              nodeId: request.nodeId,
              nodeName: request.nodeId,
              rule: request.rule,
              status: 'failed',
              detail: 'node no longer exists (an earlier fix may have replaced it) — re-scan the scope',
            })
          } else {
            results.push(await applyLintFix(node, request.rule, ctx))
          }
          progress()
          if (results.length % 10 === 0) await checkpoint()
        }
      } finally {
        figma.commitUndo()
        postToUi({ type: 'LINT_FIX_RESULT', results })
      }
      break
    }
    case 'LOAD_ANNOTATION_PANEL': {
      // @agent read: read the annotation form state for one node
      // @agent param nodeId: a TEXT node, and one the last SCAN indexed — the index is per scan, not per document
      const node = lastScanIndex.get(msg.nodeId)
      // The index is built by SCAN, so this is the same "which reading am I on" question the
      // remap inventory answers — here the dependency was not even visible.
      if (!node) {
        refuse('LOAD_ANNOTATION_PANEL', `node ${msg.nodeId} is not in the last scan — run SCAN over the page that holds it first`)
        break
      }
      if (node.type !== 'TEXT') {
        refuse('LOAD_ANNOTATION_PANEL', `node ${msg.nodeId} is a ${node.type} — annotations live on TEXT nodes`)
        break
      }
      const resolved = await resolveKey(node)
      const form = loadAnnotationForm(node)
      const html = renderAnnotationPanel(form, {
        boundVariableName: resolved.source === 'variable' ? resolved.variableName : undefined,
      })
      postToUi({ type: 'ANNOTATION_PANEL', nodeId: msg.nodeId, html })
      break
    }
    case 'SET_ANNOTATION': {
      // @agent write: write a node's annotation: export settings, docs, interaction notes
      // @agent param nodeId: a TEXT node, and one the last SCAN indexed — the index is per scan, not per document
      // @agent param form: the annotation as the panel holds it — { context, pluralEnabled, pluralOne, pluralOther, placeholders }
      const node = lastScanIndex.get(msg.nodeId)
      // A write that answers nothing is the worst of the three: silence here was
      // indistinguishable from a write that landed.
      if (!node) {
        refuse('SET_ANNOTATION', `node ${msg.nodeId} is not in the last scan — run SCAN over the page that holds it first; nothing was written`)
        break
      }
      if (node.type !== 'TEXT') {
        refuse('SET_ANNOTATION', `node ${msg.nodeId} is a ${node.type} — annotations live on TEXT nodes; nothing was written`)
        break
      }
      try {
        applyAnnotationForm(node, msg.form)
        postToUi({ type: 'ANNOTATION_SAVED', nodeId: msg.nodeId })
      } catch (error) {
        postToUi({
          type: 'ANNOTATION_ERROR',
          nodeId: msg.nodeId,
          message: error instanceof Error ? error.message : String(error),
        })
      }
      break
    }
    case 'AGENT_SET_GATES': {
      // @agent deny: the gates are the designer's switch — an agent must never set its own permissions
      // @agent param read: the channel's read gate — the panel's own switch, not something an agent sets for itself
      // @agent param write: the channel's write gate, likewise
      const gates = setGates({ read: msg.read, write: msg.write })
      // Remembered on the way through rather than on a separate save: the gates the sandbox
      // actually holds are the only ones worth persisting.
      await rememberGates(gates)
      // The command table rides along with the op manifest: the skill is rendered in the UI,
      // and a channel that can drive the whole panel should say so in the document it hands
      // the agent rather than make it discover that by asking.
      postToUi({
        type: 'AGENT_GATES',
        ...gates,
        ops: agentManifest(),
        commands: UI_COMMANDS,
        file: figma.root.name,
        pages: figma.root.children.map((page) => ({ id: page.id, name: page.name })),
        fileKey: figma.fileKey ?? null,
        // What kind of file this is and, roughly, what it holds — the MCP front filters its
        // compact tool list by the first and only reorders by the second.
        editorType: figma.editorType,
        contents: await agentFileContents(),
      })
      break
    }
    case 'AGENT_REQUEST': {
      // @agent deny: this is the channel itself; routing it through itself only recurses
      // @agent param id: the request's own id, echoed back on the response
      // @agent param op: the channel operation being asked for
      // @agent param params: that operation's parameters
      // @agent param budgetMs: how long the bridge will still wait for the answer
      // Never throws: a rejected or failed op comes back as `{ ok: false, error }` so the
      // bridge can answer the waiting CLI instead of leaving it on a timeout.
      const response = await handleAgentRequest({ id: msg.id, op: msg.op, params: msg.params, budgetMs: msg.budgetMs })
      postToUi({ type: 'AGENT_RESPONSE', ...response })
      break
    }
    case 'AGENT_CANCEL': {
      // @agent deny: the bridge withdrawing its own request, not something to call
      // @agent param ids: the request ids the bridge stopped waiting for
      // @agent param reason: why it stopped waiting
      const ids: unknown[] = Array.isArray(msg.ids) ? msg.ids : []
      for (const id of ids) {
        if (typeof id === 'string') cancelAgentRequest(id, typeof msg.reason === 'string' ? msg.reason : 'the bridge stopped waiting')
      }
      break
    }
    case 'SAVE_EXPORT_OPTIONS': {
      // @agent write: store export options in clientStorage
      // @agent param options: the export settings to store, in part or whole — target, scopeMode, modules, tokens, i18n, delivery, agent, lint, docs
      const stored = await figma.clientStorage.getAsync(EXPORT_OPTIONS_KEY)
      const merged = mergeExportOptions(stored, msg.options)
      // A file that pins its token settings is edited through the same panel: the pinned fields
      // go back into the file, so the next person (and agent) builds what was just set — and NOT
      // into this person's own settings, where they would follow them into every other file.
      // Read-only (Dev Mode, a viewer) cannot write; the file's config then still wins.
      const pinned = readFileTokenConfig()
      const own = pinned ? normalizeExportOptions(stored) : merged
      const decidedByFile = new Set<FileTokenField>(pinned ? (Object.keys(pinned) as FileTokenField[]) : [])
      if (pinned?.mapping) for (const field of MAPPING_SUPERSEDES) decidedByFile.add(field)
      const personal = { ...merged, tokens: { ...merged.tokens } }
      for (const field of decidedByFile) {
        if (field === 'mapping') continue
        ;(personal.tokens as unknown as Record<string, unknown>)[field] = (own.tokens as unknown as Record<string, unknown>)[field]
      }
      await figma.clientStorage.setAsync(EXPORT_OPTIONS_KEY, personal)
      if (pinned) {
        // The mapping is saved by the Tokens screen itself (TOKENS_MAPPING_SET): a panel save
        // writes back the switches the file pins beside it, never the mapping or what it decides.
        const fields = [...decidedByFile].filter((field) => field !== 'mapping' && !(pinned.mapping && MAPPING_SUPERSEDES.includes(field)))
        try {
          const kept = pickFileTokenConfig(merged.tokens, fields)
          writeFileTokenConfig(pinned.mapping ? withMapping(kept, pinned.mapping) : kept)
        } catch {
          /* read-only file */
        }
      }
      break
    }
    case 'SAVE_UPDATE_PREFERENCES': {
      // @agent deny: update discovery is the designer's outbound-network preference
      // @agent param preferences: normalized update-discovery preference and cached release metadata
      await figma.clientStorage.setAsync(
        UPDATE_PREFERENCES_KEY,
        normalizeUpdatePreferences(msg.preferences)
      )
      break
    }
    case 'OPEN_EXTERNAL': {
      // @agent deny: only visible UI controls may open a browser link for the designer
      // @agent param url: the validated https://github.com release or archive URL to open
      if (!/^https:\/\/github\.com\//i.test(msg.url)) {
        postToUi({ type: 'UPDATE_LINK_ERROR', message: 'only https://github.com links may be opened' })
        break
      }
      figma.openExternal(msg.url)
      break
    }
    case 'HOST_VISIBILITY': {
      // @agent deny: panel housekeeping — the panel reports whether Figma's window is visible, so long loops stop paying throttled timers (see utils/budget.ts); an agent has nothing to tell it
      // @agent param hidden: the panel's document.hidden — true while Figma's window is behind
      setHostHidden(msg.hidden === true)
      break
    }
    case 'UI_RESIZE': {
      // @agent read: resize the plugin panel chrome; the Figma document is untouched
      // @agent param width: requested panel width in pixels, clamped to 340…1240
      // @agent param height: requested panel height in pixels, clamped to 320…1200
      // @agent param persist: schedule the clamped size for storage; false is for live drag frames
      const uiSize = clampUiSize({ width: msg.width, height: msg.height })
      figma.ui.resize(uiSize.width, uiSize.height)
      if (msg.persist !== false) persistUiSizeLater(uiSize)
      postToUi({ type: 'UI_SIZE', ...uiSize, bounds: UI_BOUNDS })
      break
    }
    case 'SAVE_USER_PRESET': {
      // @agent write: store a user preset in clientStorage
      // @agent param label: what the preset is called in the list
      // @agent param values: the settings it holds
      const stored = normalizeUserPresets(await figma.clientStorage.getAsync(USER_PRESETS_KEY))
      const updated = upsertUserPreset(stored, msg.label, msg.values)
      await figma.clientStorage.setAsync(USER_PRESETS_KEY, updated)
      postToUi({ type: 'USER_PRESETS', userPresets: updated })
      break
    }
    case 'DELETE_USER_PRESET': {
      // @agent write: delete a stored user preset
      // @agent param id: the preset to delete, as the preset list gives it
      const stored = normalizeUserPresets(await figma.clientStorage.getAsync(USER_PRESETS_KEY))
      const updated = stored.filter((preset) => preset.id !== msg.id)
      await figma.clientStorage.setAsync(USER_PRESETS_KEY, updated)
      postToUi({ type: 'USER_PRESETS', userPresets: updated })
      break
    }
    /* ---- the generic canvas primitives ---- */
    case 'NODE_CREATE': {
      // @agent write: make nodes from a description — frames, text, shapes, sections, components, instances — nested
      // @agent param nodes: an array of { kind, of?, at?, props?, children? }; kind is frame|text|rectangle|ellipse|line|section|component|instance|vector|svg|star|polygon|textPath|slice, on a FigJam board also sticky|shapeWithText|connector|codeBlock|table|linkPreview (of: the URL)|gif (of: the hash), in Slides slide|slideRow (at: [row, column]), in Buzz asset (at: [row, column], of: a component to instance). A kind made in the wrong editor is refused by name — editor.capabilities says which this is
      // @agent param of: for kind "svg", the markup itself — Figma parses it and hands back a frame of real vector layers, which is how an icon arrives without anyone writing path data by hand
      // @agent param props: the same property vocabulary NODE_SET takes — name, geometry, layout, fill/stroke (a colour or {variable}), text, cornerRadius, constraints; on an instance also properties/swap/reset
      // @agent param of: for kind "instance", the component to make — the id or key COMPONENT_CATALOG gives you; a component SET answers with its default variant, which props.properties then configures
      // @agent param parent: the node the new nodes go inside — omitted, they land on the current page. This is how a card is built into a screen rather than beside it
      // @agent cost: proportional to what you ask for; one call is one undo step for the designer
      // @agent param dryRun: true answers with what it would do and changes nothing — the way to see a plan before it lands
      try {
        const specs = Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]
        const problems: string[] = []
        const plans: CreatePlan[] = []
        for (const [index, spec] of specs.entries()) {
          const plan = planCreate(spec, `nodes[${index}]`, problems)
          if (plan) plans.push(plan)
        }
        // Read whole before anything is made: one bad grandchild should not leave half a card on
        // the canvas for someone to find later.
        if (problems.length > 0) {
          refuse('NODE_CREATE', `${problems.length} problem(s): ${problems.slice(0, 4).join(' · ')}`)
          break
        }

        const parent = msg.parent && msg.parent !== 'page' ? await figma.getNodeByIdAsync(msg.parent) : figma.currentPage
        if (!parent || !('appendChild' in parent)) {
          refuse('NODE_CREATE', `parent ${msg.parent ?? '(page)'} is not a container`)
          break
        }
        const dry = msg.dryRun === true
        const made = []
        const refused: Array<{ kind: string; error: string }> = []
        for (const plan of plans) {
          try {
            made.push(await createNode(plan, parent as BaseNode & ChildrenMixin, dry))
          } catch (error) {
            // The plan was read whole, but making can still fail — a component that will not
            // import, a font that is not there. Whatever was made before it is already on the
            // canvas, so the answer has to name both halves rather than throwing them away.
            refused.push({ kind: plan.kind, error: String((error as Error)?.message || error) })
          }
        }
        if (!dry) figma.commitUndo()

        const failed = made.reduce((total, node) => total + node.failed, 0) + refused.length
        figma.notify(
          nativeLocale.russian
            ? `${dry ? 'Будет создано узлов' : 'Создано узлов'}: ${made.length}`
            : dry ? `Would create ${made.length} node(s)` : `Created ${made.length} node(s)`)
        postToUi({
          type: 'NODES_CREATED',
          dryRun: dry,
          // The notice already said "Would create"; the reply went on saying `created` for a run
          // that created nothing, which is the one word an agent counts.
          ...(dry ? { wouldCreate: made.length } : { created: made.length }),
          failed,
          nodes: made,
          ...(refused.length > 0 ? { refused } : {}),
        })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify((nativeLocale.russian ? 'Не удалось создать узлы: ' : 'Create failed: ') + message, { error: true })
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_CREATE', message })
      }
      break
    }
    case 'NODE_SET': {
      // @agent write: set properties on existing nodes, in batch, with per-property before/after
      // @agent param nodes: an array of { node: "<id>", props: {…} } — the same vocabulary NODE_CREATE takes
      // @agent param props: the node vocabulary — geometry, layout, paints (colour, {variable}, {gradient}, {image}, {shader}, or a list of them), strokes and brushes, effects, text and its runs, styles, variable bindings, prototype links, grids, animation, paths, 3D (transform3d, transformOrigin, and scene3d on a frame, component or instance). The whole list with a sentence on each is `plugin.vocabulary`, read out of the source so it cannot go stale
      // @agent param props: on an INSTANCE, properties: { Size: "Large", Label: "Continue" } sets component properties by their catalogue names (a text or boolean one may be { variable: "<token>" } to follow a token), swap: "<id|key>" changes which component it is, reset: true drops every override first
      // @agent param props: transform3d: { translateZ, rotateX, rotateY, rotateZ } is depth in pixels and tilt in degrees, always applied in that order; "none" removes it and an imported FREEFORM one is read-only. keyframes take the same four words plus perspective; a flat layer can take a 3D track directly, and removing transform3d removes its 3D tracks. Beta in Figma's API
      // @agent param props: links take on: click|hover|press|drag|timeout|keyDown|mouseEnter|mouseLeave|mouseUp|mouseDown, to: "<id>"|"back"|"close", as: NAVIGATE|SWAP|OVERLAY|SCROLL_TO|CHANGE_TO, animation: INSTANT|DISSOLVE|SMART_ANIMATE|PUSH_LEFT|MOVE_IN_TOP|…, easing: EASE_OUT|GENTLE|QUICK|BOUNCY|SLOW|… or bezier: [x1,y1,x2,y2] / spring: {mass,stiffness,damping}. Overlay position and background are read-only in Figma's API and cannot be set from here.
      // @agent param props: one link may also carry set: { variable, value } (a literal or { variable } to copy another), mode: { collection, mode } to switch a theme, and url — they run in that order before the navigation, so "remember they agreed and go on" is one interaction
      // @agent param dryRun: true answers with what it would do and changes nothing — the way to see a plan before it lands
      try {
        const rows = Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]
        const problems: string[] = []
        const planned: Array<{ id: string; steps: ReturnType<typeof planProps>['steps'] }> = []
        for (const [index, row] of rows.entries()) {
          if (typeof row !== 'object' || row === null) {
            problems.push(`nodes[${index}] must be { node, props }`)
            continue
          }
          const entry = row as { node?: unknown; id?: unknown; props?: unknown }
          // `id` too: it is what node.find and NODE_CREATE answer with, and the word an agent
          // reaches for first. Refusing it whole cost a 22-node batch on a Buzz build.
          const target = entry.node ?? entry.id
          if (typeof target !== 'string' || target === '') {
            problems.push(`nodes[${index}].node must be a node id`)
            continue
          }
          const plan = planProps(entry.props, `nodes[${index}].props`)
          problems.push(...plan.problems)
          // Only when nothing else was said: after "unknown property" it is the same news twice,
          // and it doubled the count a caller reads as the size of its mistake.
          if (plan.steps.length === 0 && plan.problems.length === 0) problems.push(`nodes[${index}].props sets nothing`)
          planned.push({ id: target, steps: plan.steps })
        }
        if (problems.length > 0) {
          refuse('NODE_SET', `${problems.length} problem(s): ${problems.slice(0, 4).join(' · ')}`)
          break
        }

        const dry = msg.dryRun === true
        const reports = []
        for (const entry of planned) {
          const node = await figma.getNodeByIdAsync(entry.id)
          if (!node || !('type' in node) || node.type === 'PAGE' || node.type === 'DOCUMENT') {
            reports.push({ node: entry.id, ok: false, error: 'no such scene node' })
            continue
          }
          const report = await applyProps(node as SceneNode, entry.steps, dry)
          const failures = report.applied
            .filter((prop) => prop.error)
            .map((prop) => `${prop.property}: ${prop.error}`)
          reports.push({
            node: entry.id,
            name: (node as SceneNode).name,
            ok: report.failed === 0,
            applied: report.applied,
            // Beside the list rather than inside it: a long `applied` is spilled to a file, and a
            // report that says something failed without saying what has answered nothing.
            ...(failures.length > 0 ? { failures } : {}),
          })
        }
        if (!dry) figma.commitUndo()

        const failed = reports.filter((report) => !report.ok).length
        figma.notify(
          nativeLocale.russian
            ? dry ? `Будет изменено узлов: ${reports.length}` : `Изменено узлов: ${reports.length - failed}`
            : dry ? `Would change ${reports.length} node(s)` : `Changed ${reports.length - failed} node(s)`)
        const touched = reports.length - failed
        postToUi({
          type: 'NODES_SET',
          dryRun: dry,
          ...(dry ? { wouldChange: touched } : { changed: touched }),
          failed,
          nodes: reports,
        })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify((nativeLocale.russian ? 'Не удалось изменить узлы: ' : 'Change failed: ') + message, { error: true })
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_SET', message })
      }
      break
    }
    case 'NODE_QUERY': {
      // @agent read: find nodes by name and type, read one by id, or list what is inside another
      // @agent param types: Figma node types to keep, e.g. ["FRAME","TEXT"]; omitted means any
      // @agent param within: search inside this node's subtree instead of the whole page — how you reach the children of something you just made
      // @agent param props: true adds each node's readable properties — geometry, layout, paints, text, prototype links, this plugin's own data, and what an instance is
      // @agent param name: keep only nodes whose name contains this, case-insensitively
      // @agent param nodeId: read this one node and nothing else — the shortest way to check what a call just did
      // @agent param pageId: search this page instead of the current one
      // @agent param limit: how many nodes come back, 50 by default and 500 at most
      // @agent param data: keep only nodes carrying this plugin data, e.g. { flow: "onboarding" } — how you find what an earlier call stamped
      try {
        const wantProps = msg.props === true
        const limit = Math.min(Math.max(msg.limit ?? 50, 1), 500)

        if (msg.nodeId) {
          const node = await figma.getNodeByIdAsync(msg.nodeId)
          if (!node || !('type' in node)) {
            refuse('NODE_QUERY', `no node with id ${msg.nodeId}`)
            break
          }
          postToUi({ type: 'NODES_FOUND', total: 1, nodes: [await describeNodeCapped(node as SceneNode, wantProps)] })
          break
        }

        // Inside one node, or across a page. Without the first, a caller could not reach the
        // children of a node it had just created — which is most of what a second call is for.
        let root: BaseNode
        if (msg.within) {
          const holder = await figma.getNodeByIdAsync(msg.within)
          if (!holder || !('children' in holder)) {
            refuse('NODE_QUERY', `no node with id ${msg.within}, or it cannot hold children`)
            break
          }
          root = holder
        } else {
          const page = msg.pageId ? await figma.getNodeByIdAsync(msg.pageId) : figma.currentPage
          if (!page || page.type !== 'PAGE') {
            refuse('NODE_QUERY', `no page with id ${msg.pageId}`)
            break
          }
          await (page as PageNode).loadAsync()
          root = page
        }
        const types = Array.isArray(msg.types) ? msg.types : null
        const wanted = typeof msg.name === 'string' ? msg.name.toLowerCase() : null
        // How a caller finds what it built last time: the stamp it left, not a name a designer
        // may since have changed.
        const stamped =
          msg.data && typeof msg.data === 'object' ? Object.entries(msg.data as Record<string, string>) : null
        const found: SceneNode[] = []
        await walkSceneNodes(root, (node) => {
          if (found.length >= limit) return
          if (types && !types.includes(node.type)) return
          if (wanted && !node.name.toLowerCase().includes(wanted)) return
          if (stamped && !stamped.every(([key, value]) => node.getPluginData(key) === value)) return
          found.push(node)
        })
        postToUi({
          type: 'NODES_FOUND',
          total: found.length,
          truncated: found.length >= limit,
          // One after another, not all at once: each read is capped on its own, and a hundred
          // parallel reads of a wedged lookup would share one ceiling and all miss it.
          nodes: await (async () => {
            const out = []
            for (const node of found) out.push(await describeNodeCapped(node, wantProps))
            return out
          })(),
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_QUERY', message: String((error as Error)?.message || error) })
      }
      break
    }

    case 'COMPONENT_CATALOG': {
      // @agent read: what this file can build with — every local component and every library one it already uses — with variant options, descriptions and how often each is used
      // @agent param query: a name substring; omitted means everything
      // @agent param source: local, library or all (default all)
      // @agent param scope: page (default) or document — the page is what a caller building a flow is working on, and loading every page is the expensive half
      // @agent param usage: false skips the instance census — quicker, but then NO library component can be found, since Figma gives plugins no way to list a library's contents
      // @agent cost: the current page is quick; scope "document" loads every page first and can take a minute or more on a large file — the older components.list op times out at 180s doing that on AllCrew Figma Workspace

      // @agent param limit: how many components come back — 100 by default, 500 at most; the reply says when it had more
      try {
        const catalog = await collectComponents({
          query: typeof msg.query === 'string' ? msg.query : undefined,
          source: msg.source,
          scope: msg.scope,
          usage: msg.usage,
          limit: msg.limit,
        })
        postToUi({ type: 'COMPONENTS_FOUND', ...catalog })
      } catch (error) {
        postToUi({
          type: 'CANVAS_ERROR',
          command: 'COMPONENT_CATALOG',
          message: String((error as Error)?.message || error),
        })
      }
      break
    }

    case 'NODE_CLONE': {
      // @agent write: copy nodes, and change the copies in the same call — the quickest way to a consistent screen is another screen
      // @agent param nodes: an array of { node: "<id>", props?: {…} }; the copy is made first and the props are applied to it, so props.name renames the copy and props.parent places it
      // @agent cost: a copy of everything inside the node; one call is one undo step

      // @agent param dryRun: true answers with what it would do and changes nothing — the way to see a plan before it lands
      try {
        const rows = Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]
        const problems: string[] = []
        const planned: Array<{ id: string; steps: ReturnType<typeof planProps>['steps'] }> = []
        for (const [index, row] of rows.entries()) {
          if (typeof row !== 'object' || row === null) {
            problems.push(`nodes[${index}] must be { node, props? }`)
            continue
          }
          const entry = row as { node?: unknown; id?: unknown; props?: unknown }
          // `id` too: it is what node.find and NODE_CREATE answer with, and the word an agent
          // reaches for first. Refusing it whole cost a 22-node batch on a Buzz build.
          const target = entry.node ?? entry.id
          if (typeof target !== 'string' || target === '') {
            problems.push(`nodes[${index}].node must be a node id`)
            continue
          }
          const plan = planProps(entry.props, `nodes[${index}].props`)
          problems.push(...plan.problems)
          planned.push({ id: target, steps: plan.steps })
        }
        if (problems.length > 0) {
          refuse('NODE_CLONE', `${problems.length} problem(s): ${problems.slice(0, 4).join(' · ')}`)
          break
        }

        const dry = msg.dryRun === true
        const reports = []
        for (const entry of planned) {
          const node = await figma.getNodeByIdAsync(entry.id)
          if (!node || !('type' in node) || node.type === 'PAGE' || node.type === 'DOCUMENT') {
            reports.push({ source: entry.id, ok: false, error: 'no such scene node' })
            continue
          }
          const source = node as SceneNode
          if (dry) {
            reports.push({ source: entry.id, name: source.name, type: source.type, ok: true, dryRun: true })
            continue
          }

          let copy: SceneNode
          try {
            copy = source.clone()
          } catch (error) {
            // A node inside an instance cannot be copied, among other refusals — one of them must
            // not cost the caller the copies that did work.
            reports.push({ source: entry.id, name: source.name, ok: false, error: String((error as Error)?.message || error) })
            continue
          }
          // `clone()` documents a parent of its own and does not always agree with where the
          // original lives, so the copy is placed explicitly: beside its source unless the caller
          // said otherwise, and stepped aside so it is not hidden exactly on top of it.
          const placedByCaller = entry.steps.some((step) => step.step === 'reparent' && step.parent !== '')
          const home = source.parent
          if (!placedByCaller && home && 'appendChild' in home) (home as BaseNode & ChildrenMixin).appendChild(copy)
          const movedByCaller = entry.steps.some(
            (step) => step.step === 'assign' && (step.property === 'x' || step.property === 'y')
          )
          const laidOut = copy.parent !== null && 'layoutMode' in copy.parent && copy.parent.layoutMode !== 'NONE'
          if (!placedByCaller && !movedByCaller && !laidOut) {
            copy.x = source.x + source.width + CLONE_GAP
            copy.y = source.y
          }

          const report = await applyProps(copy, entry.steps, false)
          reports.push({
            source: entry.id,
            node: copy.id,
            name: copy.name,
            parent: copy.parent ? { id: copy.parent.id, name: copy.parent.name } : null,
            ok: report.failed === 0,
            applied: report.applied,
          })
        }
        if (!dry) figma.commitUndo()

        const failed = reports.filter((report) => !report.ok).length
        figma.notify(
          nativeLocale.russian
            ? dry ? `Будет скопировано узлов: ${reports.length}` : `Скопировано узлов: ${reports.length - failed}`
            : dry ? `Would copy ${reports.length} node(s)` : `Copied ${reports.length - failed} node(s)`)
        const made = reports.length - failed
        postToUi({
          type: 'NODES_CLONED',
          dryRun: dry,
          ...(dry ? { wouldCopy: made } : { copied: made }),
          failed,
          nodes: reports,
        })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify((nativeLocale.russian ? 'Не удалось скопировать узлы: ' : 'Copy failed: ') + message, { error: true })
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_CLONE', message })
      }
      break
    }
    case 'NODE_GROUP': {
      // @agent write: group, ungroup, or combine nodes with a boolean operation
      // @agent param nodes: the ids to combine — they must share one parent; for "ungroup", the single group to release
      // @agent param as: group (default), ungroup, union, subtract, intersect, exclude, flatten, outline, detach — or repeat, which is Figma Draw's transform group
      // @agent param repeat: for as "repeat" — { type: LINEAR|RADIAL, count, offset, unit: RELATIVE|PIXELS, axis: HORIZONTAL|VERTICAL }. `offset` is a DISTANCE, not an angle: a radial repeat spaces its copies around the circle by itself and the offset pushes them out from the centre
      // @agent param props: applied to what comes out — the same vocabulary NODE_SET takes, so one call can group and name
      try {
        const ids = (Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]).map((id) => String(id))
        const as = typeof msg.as === 'string' ? msg.as.trim().toLowerCase() : 'group'
        if (!GROUPINGS.includes(as)) {
          refuse('NODE_GROUP', `as must be one of: ${GROUPINGS.join(', ')}`)
          break
        }
        const plan = planProps(msg.props, 'props')
        if (plan.problems.length > 0) {
          refuse('NODE_GROUP', plan.problems.join(' · '))
          break
        }

        const nodes: SceneNode[] = []
        let missing = ''
        for (const id of ids) {
          const node = await figma.getNodeByIdAsync(id)
          if (!node || !('parent' in node) || node.type === 'PAGE' || node.type === 'DOCUMENT') {
            missing = id
            break
          }
          nodes.push(node as SceneNode)
        }
        if (missing) {
          refuse('NODE_GROUP', `no such scene node: ${missing}`)
          break
        }
        if (nodes.length === 0) {
          refuse('NODE_GROUP', 'name at least one node')
          break
        }

        if (as === 'repeat') {
          // Figma Draw's transform group: one modifier per node, so a repeat is described once
          // and applied to each of them.
          const parsed = repeatModifier(msg.repeat ?? {})
          if ('problem' in parsed) {
            refuse('NODE_GROUP', `repeat ${parsed.problem}`)
            break
          }
          const modifier = parsed.modifier
          const radial = modifier.repeatType === 'RADIAL'
          const { count, offset } = modifier
          const unit = modifier.unitType
          const axis = modifier.repeatType === 'LINEAR' ? modifier.axis : 'HORIZONTAL'
          const home = nodes[0].parent
          if (!home || !('appendChild' in home)) {
            refuse('NODE_GROUP', 'the nodes have nowhere to be grouped into')
            break
          }
          const group = figma.transformGroup(
            nodes,
            home as BaseNode & ChildrenMixin,
            (home as BaseNode & ChildrenMixin).children.length,
            nodes.map(() => modifier as TransformModifier)
          )
          const report = await applyProps(group, plan.steps, false)
          figma.commitUndo()
          figma.notify(
            nativeLocale.russian
              ? `${radial ? 'Радиальный' : 'Линейный'} повтор ×${count}`
              : `${radial ? 'Radial' : 'Linear'} repeat ×${count}`)
          postToUi({
            type: 'NODES_GROUPED',
            as,
            from: ids,
            node: { id: group.id, name: group.name, type: group.type },
            repeat: `${radial ? 'radial' : axis.toLowerCase()} ×${count} offset ${offset} ${unit.toLowerCase()}`,
            applied: report.applied,
            failed: report.failed,
          })
          break
        }

        if (as === 'detach') {
          // Per node, like `outline`: an instance stops being one and becomes an ordinary frame,
          // which is the only way to edit what a component would otherwise own.
          const freed: Array<Record<string, unknown>> = []
          for (const node of nodes) {
            if (node.type !== 'INSTANCE') {
              freed.push({ node: node.id, name: node.name, ok: false, error: `a ${node.type} is not an instance` })
              continue
            }
            // Read before the detach, not after it: `detachInstance` destroys the instance and
            // mints a frame in its place, so `node.name` afterwards threw "the node with id … does
            // not exist" — and threw again inside the catch, which turned a detach that had
            // WORKED into a command that answered with a crash.
            const was = { node: node.id, name: node.name }
            try {
              const frame = (node as InstanceNode).detachInstance()
              if (plan.steps.length > 0) await applyProps(frame, plan.steps, false)
              freed.push({ ...was, ok: true, detached: frame.id, into: frame.name })
            } catch (error) {
              freed.push({ ...was, ok: false, error: String((error as Error)?.message || error) })
            }
          }
          figma.commitUndo()
          const wrong = freed.filter((one) => one.ok === false).length
          figma.notify(
            nativeLocale.russian
              ? wrong > 0 ? `Не удалось отсоединить: ${wrong}` : `Отсоединено: ${freed.length}`
              : wrong > 0 ? `${wrong} could not be detached` : `Detached ${freed.length}`)
          postToUi({ type: 'NODES_GROUPED', as, failed: wrong, nodes: freed })
          break
        }

        if (as === 'outline') {
          // Per node, not a combine: a stroke becomes a filled shape of its own, which is what
          // an icon needs before anyone can recolour it as a fill.
          const outlined: Array<Record<string, unknown>> = []
          for (const node of nodes) {
            const holder = node as SceneNode & { outlineStroke?: () => VectorNode | null }
            if (typeof holder.outlineStroke !== 'function') {
              outlined.push({ node: node.id, ok: false, error: `a ${node.type} has no stroke to outline` })
              continue
            }
            const vector = holder.outlineStroke()
            if (!vector) {
              outlined.push({ node: node.id, name: node.name, ok: false, error: 'nothing to outline — the node has no stroke' })
              continue
            }
            if (plan.steps.length > 0) await applyProps(vector, plan.steps, false)
            outlined.push({ node: node.id, name: node.name, ok: true, outlined: vector.id })
          }
          figma.commitUndo()
          const wrong = outlined.filter((one) => one.ok === false).length
          figma.notify(
            nativeLocale.russian
              ? wrong > 0 ? `Не удалось перевести в контуры: ${wrong}` : `Переведено в контуры: ${outlined.length}`
              : wrong > 0 ? `${wrong} could not be outlined` : `Outlined ${outlined.length}`)
          postToUi({ type: 'NODES_GROUPED', as, failed: wrong, nodes: outlined })
          break
        }

        if (as === 'ungroup') {
          if (nodes.length !== 1) {
            refuse('NODE_GROUP', 'ungroup releases one group at a time')
            break
          }
          const released = figma.ungroup(nodes[0] as GroupNode)
          figma.commitUndo()
          figma.notify(
            nativeLocale.russian
              ? `Разгруппировано узлов: ${released.length}`
              : `Released ${released.length} node(s)`)
          postToUi({
            type: 'NODES_GROUPED',
            as,
            released: released.map((node) => ({ id: node.id, name: node.name, type: node.type })),
          })
          break
        }

        // Figma will not combine nodes from two parents, and the error it gives says nothing
        // about which ones — so the check is here, where the ids are still in hand.
        const parent = nodes[0].parent
        if (!parent || nodes.some((node) => node.parent !== parent)) {
          refuse('NODE_GROUP', 'every node must sit in the same parent')
          break
        }
        const home = parent as BaseNode & ChildrenMixin

        let made: SceneNode
        switch (as) {
          case 'group':
            made = figma.group(nodes, home)
            break
          case 'flatten':
            made = figma.flatten(nodes, home)
            break
          case 'union':
            made = figma.union(nodes, home)
            break
          case 'subtract':
            made = figma.subtract(nodes, home)
            break
          case 'intersect':
            made = figma.intersect(nodes, home)
            break
          default:
            made = figma.exclude(nodes, home)
        }

        const report = await applyProps(made, plan.steps, false)
        figma.commitUndo()
        figma.notify(
          nativeLocale.russian
            ? `${groupNotice(as)}: ${made.name}`
            : `${as[0].toUpperCase()}${as.slice(1)}: ${made.name}`)
        postToUi({
          type: 'NODES_GROUPED',
          as,
          from: ids,
          node: { id: made.id, name: made.name, type: made.type },
          applied: report.applied,
          failed: report.failed,
        })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify((nativeLocale.russian ? 'Не удалось сгруппировать узлы: ' : 'Group failed: ') + message, { error: true })
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_GROUP', message })
      }
      break
    }
    case 'COMPONENT_MAKE': {
      // @agent write: turn nodes into components, or combine components into a variant set
      // @agent param nodes: ids, or { node: "<id>", name: "Size=L" } to name each one on the way — a variant set's axes ARE the components' names, so "Size=L, State=Default" is what makes Size and State
      // @agent param as: component (default — each node becomes its own component) or set (they are combined as variants, converting any that are not components yet)
      // @agent param name: what the result is called — the set when as is "set", otherwise the first component
      // @agent param description: the result's description, which is what a designer reads in the assets panel and what an agent reads instead of guessing from layer names
      // @agent param props: applied to what comes out, the same vocabulary NODE_SET takes
      // @agent param links: documentation URLs for the component — where the real spec lives
      try {
        requireEditor('components.create', 'COMPONENT_MAKE')
        const rows = Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]
        const as = typeof msg.as === 'string' ? msg.as.trim().toLowerCase() : 'component'
        if (as !== 'component' && as !== 'set') {
          refuse('COMPONENT_MAKE', 'as must be "component" or "set"')
          break
        }
        const plan = planProps(msg.props, 'props')
        if (plan.problems.length > 0) {
          refuse('COMPONENT_MAKE', plan.problems.join(' · '))
          break
        }

        // A URL, or Figma's own `{ uri }` shape — anything else is named rather than dropped, and
        // named BEFORE anything is made. Filtering silently meant a caller who wrote
        // `{ name, uri }`, which is what the API itself hands back, got a component with no
        // documentation and a reply that said it had gone well.
        let documentation: Array<{ uri: string }> | null = null
        if (Array.isArray(msg.links)) {
          const uris: string[] = []
          const wrong: string[] = []
          for (const link of msg.links as unknown[]) {
            const uri =
              typeof link === 'string'
                ? link
                : typeof (link as { uri?: unknown })?.uri === 'string'
                  ? String((link as { uri: string }).uri)
                  : null
            if (uri && uri.trim() !== '') uris.push(uri.trim())
            else wrong.push(JSON.stringify(link))
          }
          if (wrong.length > 0) {
            refuse('COMPONENT_MAKE', `links must be URLs or { uri }, not ${wrong.slice(0, 3).join(', ')}`)
            break
          }
          documentation = uris.map((uri) => ({ uri }))
        }

        const wanted: Array<{ id: string; name?: string }> = []
        for (const [index, row] of rows.entries()) {
          if (typeof row === 'string') {
            wanted.push({ id: row })
            continue
          }
          const entry = row as { node?: unknown; name?: unknown }
          if (typeof entry?.node !== 'string') {
            refuse('COMPONENT_MAKE', `nodes[${index}] must be an id or { node, name }`)
            wanted.length = 0
            break
          }
          wanted.push({ id: entry.node, ...(typeof entry.name === 'string' ? { name: entry.name } : {}) })
        }
        if (wanted.length === 0) break

        const made: ComponentNode[] = []
        const reports: Array<Record<string, unknown>> = []
        for (const entry of wanted) {
          const node = await figma.getNodeByIdAsync(entry.id)
          if (!node || !('type' in node) || node.type === 'PAGE' || node.type === 'DOCUMENT') {
            reports.push({ source: entry.id, ok: false, error: 'no such scene node' })
            continue
          }
          try {
            // Already a component: taken as it is, so "combine these three" works whether they
            // were components already or three frames a moment ago.
            const component =
              node.type === 'COMPONENT' ? node : figma.createComponentFromNode(node as SceneNode)
            if (entry.name) component.name = entry.name
            made.push(component)
            reports.push({ source: entry.id, node: component.id, name: component.name, ok: true })
          } catch (error) {
            reports.push({ source: entry.id, ok: false, error: String((error as Error)?.message || error) })
          }
        }

        let set: ComponentSetNode | null = null
        if (as === 'set') {
          if (made.length < 2) {
            refuse('COMPONENT_MAKE', 'a variant set needs at least two components')
            break
          }
          const home = made[0].parent
          if (!home || !('appendChild' in home)) {
            refuse('COMPONENT_MAKE', 'the components have nowhere to be combined into')
            break
          }
          set = figma.combineAsVariants(made, home as BaseNode & ChildrenMixin)
        }

        const result = set ?? made[0]
        if (result) {
          if (typeof msg.name === 'string' && msg.name.trim() !== '') result.name = msg.name.trim()
          if (typeof msg.description === 'string') result.description = msg.description
          // Where the real documentation lives. An agent that has it stops guessing the intent
          // from layer names, which is why the docs export reads them too.
          if (documentation) result.documentationLinks = documentation
        }
        const applied = result && plan.steps.length > 0 ? await applyProps(result, plan.steps, false) : null
        figma.commitUndo()

        const failed = reports.filter((report) => !report.ok).length
        figma.notify(
          nativeLocale.russian
            ? set ? `Набор вариантов: ${set.name}` : `Компонентов: ${made.length}`
            : set ? `Variant set: ${set.name}` : `${made.length} component(s)`)
        postToUi({
          type: 'COMPONENTS_MADE',
          as,
          made: made.length,
          failed,
          ...(set
            ? {
                set: {
                  id: set.id,
                  name: set.name,
                  key: set.key,
                  properties: describeProperties(set),
                  variants: set.children.map((child) => child.name),
                },
              }
            : // The same courtesy the set already had: a reply that had just written a name, a
              // description and a documentation link answered with none of them, so there was no
              // way to see that they had landed short of reading the node back.
              result
              ? {
                  component: {
                    id: result.id,
                    name: result.name,
                    key: result.key,
                    ...(describeProperties(result) ? { properties: describeProperties(result) } : {}),
                    ...(result.description ? { description: result.description } : {}),
                    ...(result.documentationLinks.length > 0
                      ? { documentation: result.documentationLinks.map((link) => link.uri) }
                      : {}),
                  },
                }
              : {}),
          nodes: reports,
          ...(applied ? { applied: applied.applied } : {}),
        })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify((nativeLocale.russian ? 'Ошибка компонента: ' : 'Component failed: ') + message, { error: true })
        postToUi({ type: 'CANVAS_ERROR', command: 'COMPONENT_MAKE', message })
      }
      break
    }
    case 'COMPONENT_PROPERTY': {
      // @agent write: add, rename, retype or remove a component's properties — and bind them to the layers they drive
      // @agent param component: the COMPONENT or COMPONENT_SET to change
      // @agent param add: [{ name, type: BOOLEAN|TEXT|INSTANCE_SWAP|VARIANT|SLOT, default, bind?: ["<layer id>"], preferred?: ["<component id or key>"] }]
      // @agent param add: a SLOT takes no default and needs no binding — Figma creates its node and its property together, and settings: { minChildren, maxChildren, stretchChildOnInsert, displayEmptyByDefault, allowPreferredValuesOnly } configures what may go in it
      // @agent param bind: [{ node, property }] — pointing an existing property at another layer. WITHOUT a binding a property shows in the panel and changes nothing on the canvas, which is the usual reason one "does not work"
      // @agent param edit: [{ name, rename?, default?, preferred? }] — name the property as it stands and give at least one change
      // @agent param remove: ["<property name>"] — the property goes, and every instance loses what it was setting
      try {
        const holder = await figma.getNodeByIdAsync(msg.component)
        if (!holder || (holder.type !== 'COMPONENT' && holder.type !== 'COMPONENT_SET')) {
          refuse('COMPONENT_PROPERTY', `${msg.component} is not a component or a component set`)
          break
        }
        const owner = holder as ComponentNode | ComponentSetNode
        const plan = planComponentProperties({ add: msg.add, edit: msg.edit, remove: msg.remove, bind: msg.bind })
        if (plan.problems.length > 0) {
          refuse('COMPONENT_PROPERTY', plan.problems.join(' · '))
          break
        }

        const done: Array<Record<string, unknown>> = []
        const bindings: Array<{ node: string; property: string; type: PropertyType }> = []

        for (const entry of plan.add) {
          try {
            const preferred = entry.preferred ? await preferredValues(entry.preferred) : undefined
            let full: string
            if (entry.type === 'SLOT') {
              // A slot is not just a property: `createSlot` makes the node AND the property that
              // drives it, which is why there is nothing to bind afterwards. Only a component can
              // hold one — a set holds variants, and each of them has its own slots.
              if (owner.type !== 'COMPONENT') {
                throw new Error('a slot belongs to a component, not to a component set — add it to a variant')
              }
              const before = Object.keys(definitionsOf(owner))
              const slot = (owner as ComponentNode).createSlot()
              const made = Object.keys(definitionsOf(owner)).find((key) => !before.includes(key))
              if (!made) throw new Error('the slot was created but Figma reported no property for it')
              // Renamed rather than named, because `createSlot` chooses the name itself.
              full = owner.editComponentProperty(made, {
                name: entry.name,
                ...(entry.settings ? { slotSettings: entry.settings as SlotSettings } : {}),
                ...(preferred ? { preferredValues: preferred } : {}),
              })
              done.push({ added: full, type: entry.type, node: slot.id })
              continue
            }
            full = owner.addComponentProperty(
              entry.name,
              entry.type,
              entry.default as string | boolean,
              preferred ? { preferredValues: preferred } : undefined
            )
            done.push({ added: full, type: entry.type })
            for (const node of entry.bind ?? []) bindings.push({ node, property: full, type: entry.type })
          } catch (error) {
            done.push({ added: entry.name, ok: false, error: String((error as Error)?.message || error) })
          }
        }

        for (const entry of plan.edit) {
          const key = propertyKey(owner, entry.name)
          if (!key) {
            done.push({ edited: entry.name, ok: false, error: noSuchProperty(owner, entry.name) })
            continue
          }
          try {
            const full = owner.editComponentProperty(key, {
              ...(entry.rename ? { name: entry.rename } : {}),
              ...(entry.default === undefined ? {} : { defaultValue: entry.default }),
              // Planned, validated, and then quietly left out of the call: an edit that named only
              // preferred values changed nothing and said it had worked.
              ...(entry.preferred ? { preferredValues: await preferredValues(entry.preferred) } : {}),
            })
            done.push({ edited: full })
          } catch (error) {
            done.push({ edited: entry.name, ok: false, error: String((error as Error)?.message || error) })
          }
        }

        for (const name of plan.remove) {
          const key = propertyKey(owner, name)
          if (!key) {
            done.push({ removed: name, ok: false, error: noSuchProperty(owner, name) })
            continue
          }
          // A slot is a property AND a node. Figma deletes the first and leaves the second, and
          // saying so beats letting someone find an unexplained empty frame in their component.
          const wasSlot = definitionsOf(owner)[key]?.type === 'SLOT'
          try {
            owner.deleteComponentProperty(key)
            done.push({ removed: key, ...(wasSlot ? { note: "the slot's own layer stays on the canvas" } : {}) })
          } catch (error) {
            done.push({ removed: name, ok: false, error: String((error as Error)?.message || error) })
          }
        }

        // Bindings named on their own carry no type, so the field comes from the definition.
        for (const entry of plan.bind) {
          const definitions = definitionsOf(owner)
          const key = Object.keys(definitions).find(
            (candidate) => candidate === entry.property || humanPropertyName(candidate) === entry.property
          )
          if (!key) {
            done.push({ bound: entry.property, ok: false, error: `no such property on ${owner.name}` })
            continue
          }
          bindings.push({ node: entry.node, property: key, type: definitions[key].type as PropertyType })
        }

        for (const entry of bindings) {
          const field = bindingField(entry.type)
          const node = await figma.getNodeByIdAsync(entry.node)
          if (!field) {
            done.push({ bound: entry.property, ok: false, error: 'a VARIANT property is not bound to a layer' })
            continue
          }
          if (!node || !('componentPropertyReferences' in node)) {
            done.push({ bound: entry.property, ok: false, error: `no such layer ${entry.node}` })
            continue
          }
          try {
            const layer = node as SceneNode
            layer.componentPropertyReferences = { ...(layer.componentPropertyReferences ?? {}), [field]: entry.property }
            done.push({ bound: entry.property, to: layer.name, drives: field })
          } catch (error) {
            done.push({ bound: entry.property, ok: false, error: String((error as Error)?.message || error) })
          }
        }

        figma.commitUndo()
        const failed = done.filter((one) => one.ok === false).length
        figma.notify(
          nativeLocale.russian
            ? failed > 0 ? `Ошибок: ${failed} из ${done.length}` : `Изменений: ${done.length}`
            : failed > 0 ? `${failed} of ${done.length} failed` : `${done.length} change(s)`)
        postToUi({
          type: 'COMPONENT_PROPERTIES',
          component: { id: owner.id, name: owner.name },
          failed,
          done,
          properties: describeProperties(owner),
        })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify((nativeLocale.russian ? 'Не удалось изменить свойство: ' : 'Property failed: ') + message, { error: true })
        postToUi({ type: 'CANVAS_ERROR', command: 'COMPONENT_PROPERTY', message })
      }
      break
    }
    case 'NODE_EXPORT': {
      // @agent read: render nodes to PNG, JPG, SVG or PDF and hand the files back — nothing in the document changes (withoutChildren briefly clones and deletes a throwaway node; the document is back to itself once the call returns)
      // @agent param nodes: the ids to render
      // @agent param width: render to this width in pixels and let the height follow — instead of scale, not beside it
      // @agent param height: render to this height in pixels and let the width follow
      // @agent param outlineText: SVG only — true (the default) turns text into paths, so the file needs no font; false keeps it as text
      // @agent param format: PNG (default), JPG, SVG, PDF — or MP4, GIF, WEBM, which render the frame's ANIMATION rather than its appearance
      // @agent param scale: 1 by default; or give width or height instead and the other follows. A video takes a scale from 0.5, 0.75, 1, 1.5, 2, 3, 4 and nothing between
      // @agent param fps: video only — MP4 and WEBM take 12, 24, 30 or 60; GIF takes 8, 12, 15, 24 or 30
      // @agent param quality: MP4 and WEBM only — LOW, MEDIUM or HIGH
      // @agent param loop: GIF only — how many times it repeats; 0 is forever
      // @agent param withoutChildren: PNG or JPG only — renders the node's own pixels with every descendant hidden, so an overlay (a badge, a reading-time chip) Figma would otherwise bake into the render stays out of it. See image.plate for the same render with the transient write called out explicitly.
      // @agent param contentsOnly: PNG, JPG or SVG — false renders what overlaps the node from outside it too (Figma's "Ignore overlapping layers" switch, inverted); true is Figma's default
      // @agent param useAbsoluteBounds: render the node's full bounds even where a parent clips or a mask crops it — the way to get a layer whose art spills outside its frame
      // @agent param colorProfile: DOCUMENT (default), SRGB or DISPLAY_P3_V4 — the profile the raster is written in
      // @agent param svgIdAttribute: SVG only — keep Figma's layer ids as `id=` attributes, so a build can address a part of the drawing
      // @agent param svgSimplifyStroke: SVG only — true (the default) collapses a stroke into an outlined path; false keeps it a stroked path
      // @agent param offset: skip this many node ids; when the answer has nextOffset, call again from there
      // @agent param maxPixels: raster/video pixel ceiling checked before exportAsync (40 million by default)
      // @agent param budgetBytes: raw reply-byte budget, clamped below the 3 MiB transport ceiling
      // @agent param byteOffset: one node only — a render larger than one reply (a 1080×1920 video) comes back in parts: the answer carries totalBytes and nextByteOffset; call again with that byteOffset (same node and settings, nothing is rendered twice) and join the parts in order
      // @agent cost: one render each. Replies stop before the transport cap and return remaining/nextOffset; lower scale when a node is reported too large. A video costs far more than a picture because it renders every frame.
      try {
        // `{"id": "1:2"}` is what every other node-taking command accepts, and an agent that sent
        // it here got `"node":"[object Object]", "error":"no such exportable node"` — a refusal
        // that named neither the id it was given nor the shape it wanted.
        const ids = (Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]).map((entry) => {
          if (typeof entry === 'string') return entry
          const candidate = (entry as { id?: unknown; nodeId?: unknown } | null) ?? {}
          const id = typeof candidate.id === 'string' ? candidate.id : candidate.nodeId
          if (typeof id === 'string') return id
          throw new Error(`nodes takes ids as strings (or { id }); got ${JSON.stringify(entry)}`)
        })
        const format = (typeof msg.format === 'string' ? msg.format : 'PNG').trim().toUpperCase()
        if (!EXPORT_FORMATS.includes(format)) {
          refuse('NODE_EXPORT', `format must be one of: ${EXPORT_FORMATS.join(', ')}`)
          break
        }

        const scale = typeof msg.scale === 'number' ? msg.scale : 1
        const video = VIDEO_FORMATS.includes(format)
        if (video && typeof msg.width !== 'number' && typeof msg.height !== 'number' && !VIDEO_SCALES.includes(scale)) {
          refuse('NODE_EXPORT', `a ${format} takes a scale of ${VIDEO_SCALES.join(', ')} — ${scale} is not one of them`)
          break
        }
        const fps = msg.fps
        if (fps !== undefined && (!video || !VIDEO_FPS[format].includes(fps))) {
          refuse(
            'NODE_EXPORT',
            video ? `${format} takes ${VIDEO_FPS[format].join(', ')} frames a second` : 'fps belongs to a video format'
          )
          break
        }
        const quality = msg.quality
        if (quality !== undefined && (format === 'GIF' || !video || !['LOW', 'MEDIUM', 'HIGH'].includes(quality))) {
          refuse('NODE_EXPORT', 'quality is LOW, MEDIUM or HIGH, and belongs to MP4 or WEBM')
          break
        }
        if (msg.loop !== undefined && format !== 'GIF') {
          refuse('NODE_EXPORT', 'loop belongs to a GIF')
          break
        }
        const withoutChildren = msg.withoutChildren === true
        if (withoutChildren && (format === 'SVG' || format === 'PDF' || video)) {
          refuse('NODE_EXPORT', 'withoutChildren only works for PNG or JPG — SVG, PDF and the video formats have no "hide the children" clone to lean on')
          break
        }

        const constraint: ExportSettingsConstraints =
          typeof msg.width === 'number'
            ? { type: 'WIDTH', value: msg.width }
            : typeof msg.height === 'number'
              ? { type: 'HEIGHT', value: msg.height }
              : { type: 'SCALE', value: scale }

        // Fields Figma's own export panel carries and this command used to drop. Collected once:
        // every branch below needs the same ones, and a per-branch spread drifted apart.
        const extras: Record<string, unknown> = {
          ...(msg.contentsOnly === undefined ? {} : { contentsOnly: msg.contentsOnly === true }),
          ...(msg.useAbsoluteBounds === undefined ? {} : { useAbsoluteBounds: msg.useAbsoluteBounds === true }),
          ...(typeof msg.colorProfile === 'string' ? { colorProfile: msg.colorProfile.toUpperCase() } : {}),
        }

        const files: unknown[] = []
        const reports: Array<Record<string, unknown>> = []
        const taken = new Set<string>()
        const offset = typeof msg.offset === 'number' ? Math.max(0, Math.floor(msg.offset)) : 0
        const guard = new ExportGuard({
          budgetBytes: typeof msg.budgetBytes === 'number' ? msg.budgetBytes : EXPORT_BUDGET,
          maxPixels: typeof msg.maxPixels === 'number' ? msg.maxPixels : undefined,
        })
        let cursor = offset
        let stoppedOn: string | null = null

        while (cursor < ids.length) {
          const gate = await guard.beforeRender(cursor)
          if (!gate.include) {
            stoppedOn = gate.stoppedOn ?? 'bytes'
            break
          }
          const id = ids[cursor]
          const node = await figma.getNodeByIdAsync(id)
          if (!node || !('exportAsync' in node)) {
            reports.push({ node: id, ok: false, error: 'no such exportable node' })
            cursor += 1
            continue
          }
          const scene = node as SceneNode
          const clipped = clippedBy(scene)
          if (clipped && clipped.visible === 0) {
            reports.push({
              node: id,
              name: scene.name,
              ok: false,
              error:
                `renders nothing: it sits outside ${clipped.by}, which clips its content. ` +
                `Turn off "Clip content" on that frame, or export the frame itself.`,
            })
            cursor += 1
            continue
          }
          if (video && !isTopLevelThroughSections(scene)) {
            const top = scene.getTopLevelFrame()
            reports.push({
              node: id,
              name: scene.name,
              ok: false,
              error:
                `a ${format} renders a top-level frame's whole animation, and this layer is nested` +
                (top ? ` — export "${top.name}" (${top.id}) instead` : ' with no top-level frame above it'),
            })
            cursor += 1
            continue
          }
          if (format !== 'SVG' && format !== 'PDF') {
            const pixels = pixelRefusal(scene, constraint as ExportConstraint, guard.maxPixels)
            if (pixels.error) {
              reports.push({ node: id, name: scene.name, ok: false, error: pixels.error })
              cursor += 1
              continue
            }
            const preflight = guard.preflightRaster(pixels.render, cursor)
            if (!preflight.include) {
              stoppedOn = 'bytes'
              if (preflight.firstItemTooLarge) {
                reports.push({
                  node: id,
                  name: scene.name,
                  ok: false,
                  error:
                    'the estimated raster cannot fit one transport-safe reply; ' +
                    'lower scale or use a WIDTH/HEIGHT constraint',
                })
                cursor += 1
              }
              break
            }
          }

          try {
            if (format === 'SVG') {
              const svg = await scene.exportAsync({
                ...extras,
                format: 'SVG_STRING',
                svgOutlineText: msg.outlineText !== false,
                ...(msg.svgIdAttribute === undefined ? {} : { svgIdAttribute: msg.svgIdAttribute === true }),
                ...(msg.svgSimplifyStroke === undefined ? {} : { svgSimplifyStroke: msg.svgSimplifyStroke === true }),
              } as ExportSettingsSVGString)
              const admitted = guard.admit(svg.length, cursor)
              if (!admitted.include) {
                stoppedOn = 'bytes'
                if (admitted.firstItemTooLarge) {
                  reports.push({
                    node: id,
                    name: scene.name,
                    ok: false,
                    error:
                      `this export is ${svg.length} bytes, too large for one transport-safe reply; ` +
                      'simplify the node or export a smaller subtree',
                  })
                  cursor += 1
                }
                break
              }
              const name = exportName(scene.name, 'svg', taken)
              files.push(textFile(name, 'image/svg+xml', svg))
              reports.push({ node: id, name: scene.name, ok: true, file: name, bytes: svg.length })
              cursor += 1
              continue
            }

            const byteOffset = typeof msg.byteOffset === 'number' && msg.byteOffset >= 0 ? Math.floor(msg.byteOffset) : null
            const partKey = JSON.stringify([id, format, constraint, fps, quality, msg.loop, withoutChildren, extras])
            let bytes: Uint8Array
            if (byteOffset !== null && byteOffset > 0 && partedExport?.key === partKey) {
              bytes = partedExport.bytes
            } else if (video) {
              bytes = await scene.exportAsync({
                format,
                constraint,
                ...(fps === undefined ? {} : { fps }),
                ...(quality === undefined ? {} : { quality }),
                ...(msg.loop === undefined ? {} : { loopCount: msg.loop }),
              } as ExportSettingsMP4 | ExportSettingsGIF | ExportSettingsWEBM)
            } else if (format === 'PDF') {
              bytes = await scene.exportAsync({ format: 'PDF' })
            } else {
              bytes = withoutChildren
                ? await exportPlate(scene, {
                    format: format as 'PNG' | 'JPG',
                    constraint,
                    ...extras,
                    maxPixels: guard.maxPixels,
                  })
                : await scene.exportAsync({ format: format as 'PNG' | 'JPG', constraint, ...extras } as ExportSettingsImage)
            }
            // One node whose render outgrows a reply ships in parts instead of being refused: the
            // bytes are kept, this answer carries the first slice, and byteOffset fetches the rest.
            if (ids.length === 1 && (byteOffset !== null || bytes.length > guard.budgetBytes - guard.spent)) {
              const start = Math.min(byteOffset ?? 0, bytes.length)
              const room = Math.max(1, guard.budgetBytes - guard.spent - 64 * 1024)
              const end = Math.min(bytes.length, start + room)
              if (end < bytes.length || start > 0) {
                partedExport = { key: partKey, bytes, at: Date.now() }
                const ext = format.toLowerCase()
                const partName = exportName(`${scene.name}.part-${String(Math.floor(start / room)).padStart(3, '0')}`, ext, taken)
                const slice = bytes.slice(start, end)
                files.push(binaryFile(partName, EXPORT_MIME[format], slice))
                guard.admit(slice.length, cursor)
                reports.push({
                  node: id,
                  name: scene.name,
                  ok: true,
                  file: partName,
                  bytes: slice.length,
                  part: { byteOffset: start, totalBytes: bytes.length, ...(end < bytes.length ? { nextByteOffset: end } : { last: true }) },
                })
                if (end >= bytes.length) partedExport = null
                cursor += 1
                continue
              }
            }
            const admitted = guard.admit(bytes.length, cursor)
            if (!admitted.include) {
              stoppedOn = 'bytes'
              if (admitted.firstItemTooLarge) {
                reports.push({
                  node: id,
                  name: scene.name,
                  ok: false,
                  error:
                    `this export is ${bytes.length} bytes, too large for one transport-safe reply; ` +
                    'export the node alone to get it in parts (byteOffset), or lower scale or use a WIDTH/HEIGHT constraint',
                })
                cursor += 1
              }
              break
            }
            const ext = format.toLowerCase()
            const name = exportName(scene.name, ext, taken)
            files.push(binaryFile(name, EXPORT_MIME[format], bytes))
            reports.push({
              node: id,
              name: scene.name,
              ok: true,
              file: name,
              bytes: bytes.length,
              ...(clipped
                ? { clipped: { by: clipped.by, renderedPx: Math.round(clipped.visible), ownPx: Math.round(clipped.own) } }
                : {}),
            })
            cursor += 1
          } catch (error) {
            reports.push({ node: id, name: scene.name, ok: false, error: String((error as Error)?.message || error) })
            cursor += 1
          }
        }

        postToUi({
          type: 'NODES_EXPORTED',
          format,
          files,
          nodes: reports,
          bytes: guard.spent,
          budgetBytes: guard.budgetBytes,
          ...(offset > 0 ? { offset } : {}),
          ...(stoppedOn ? { stoppedOn } : {}),
          ...(cursor < ids.length ? { remaining: ids.length - cursor, nextOffset: cursor } : {}),
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_EXPORT', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'FONT_FAMILY_AXES': {
      // @agent read: list the OpenType variation axis tags a font family accepts; null means the family is static
      // @agent param family: exact font family name, for example "Roboto Flex"
      try {
        const family = typeof msg.family === 'string' ? msg.family.trim() : ''
        if (!family) throw new Error('family must be a non-empty font family name')
        const axes = figma.getFontFamilyVariationAxes(family)
        postToUi({ type: 'FONT_FAMILY_AXES', family, variable: axes !== null, axes: axes ?? [] })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'FONT_FAMILY_AXES', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'MOTION_STYLES': {
      // @agent read: Figma-provided and local custom animation styles, including every ordered entry a custom style owns
      try {
        const styles = figma.motion.figmaAnimationStyles().map((style) => ({
          type: 'FIGMA' as const,
          styleId: style.styleId,
          name: style.name,
          ...(style.description ? { description: style.description } : {}),
          ...(style.props ? { props: style.props } : {}),
        }))
        const local =
          typeof figma.getLocalCustomAnimationStylesAsync === 'function'
            ? await figma.getLocalCustomAnimationStylesAsync()
            : []
        const customStyles = local.map((style) => ({
          type: 'CUSTOM' as const,
          id: style.id,
          key: style.key,
          name: style.name,
          ...(style.description ? { description: style.description } : {}),
          entries: style.animationEntries.map((entry) => ({
            id: entry.id,
            styleId: entry.styleId,
            name: entry.name,
            ...(entry.description ? { description: entry.description } : {}),
            ...(entry.duration === undefined ? {} : { duration: entry.duration }),
            ...(entry.timelineOffset === undefined ? {} : { timelineOffset: entry.timelineOffset }),
            ...(entry.props ? { props: entry.props } : {}),
          })),
        }))
        postToUi({
          type: 'MOTION_STYLES',
          total: styles.length + customStyles.length,
          styles,
          customStyles,
          playheadPosition: figma.motion.playheadPosition,
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'MOTION_STYLES', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'MOTION_STYLE_SET': {
      // @agent write: create a local custom animation style or replace one by id, preserving its ordered Figma animation entries
      // @agent param id: local custom animation style id to update; omit to create a new style
      // @agent param name: final custom style name
      // @agent param description: final description; omitted preserves it on update
      // @agent param entries: ordered [{ style, props? }] using Figma animation styleIds or names from MOTION_STYLES
      try {
        requireEditor('styles.create', 'MOTION_STYLE_SET')
        const name = typeof msg.name === 'string' ? msg.name.trim() : ''
        if (!name) throw new Error('name must be a non-empty custom animation style name')
        if (!Array.isArray(msg.entries)) throw new Error('entries must be an array of { style, props? }')

        const available = figma.motion.figmaAnimationStyles()
        const entries: Array<{ styleId: string; props: Record<string, AnimationStylePropValue> }> = []
        for (const [index, raw] of msg.entries.entries()) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`entries[${index}] must be { style, props? }`)
          }
          const ref = typeof raw.style === 'string' ? raw.style.trim() : ''
          if (!ref) throw new Error(`entries[${index}].style must name a Figma animation from MOTION_STYLES`)
          const resolved = resolveFigmaAnimationStyle(ref, available)
          if (raw.props !== undefined && (!raw.props || typeof raw.props !== 'object' || Array.isArray(raw.props))) {
            throw new Error(`entries[${index}].props must be an object`)
          }
          const props: Record<string, AnimationStylePropValue> = {}
          for (const [prop, value] of Object.entries(raw.props ?? {})) {
            const alias = value as { variable?: unknown }
            if (typeof alias?.variable === 'string' && alias.variable.trim()) {
              const variable = await resolveVariableRef(alias.variable.trim())
              props[prop] = { type: 'VARIABLE_ALIAS', id: variable.id }
            } else {
              props[prop] = value as AnimationStylePropValue
            }
          }
          entries.push({ styleId: resolved.styleId, props })
        }

        const local = await figma.getLocalCustomAnimationStylesAsync()
        const id = typeof msg.id === 'string' ? msg.id.trim() : ''
        const existing = id ? local.find((style) => style.id === id) : undefined
        if (id && !existing) throw new Error(`no local custom animation style has id "${id}"`)
        const style = existing ?? figma.createCustomAnimationStyle()
        const created = !existing
        const previous = {
          name: style.name,
          description: style.description,
          entries: style.animationEntries.map((entry) => ({ styleId: entry.styleId, props: entry.props ?? {} })),
        }
        if (msg.description !== undefined && typeof msg.description !== 'string') {
          throw new Error('description must be a string')
        }

        try {
          await replaceCustomAnimationEntries(style, entries)
          style.name = name
          if (msg.description !== undefined) style.description = msg.description
        } catch (error) {
          if (created) {
            style.remove()
          } else {
            try {
              await replaceCustomAnimationEntries(style, previous.entries)
              style.name = previous.name
              style.description = previous.description
            } catch (rollbackError) {
              throw new Error(
                `${String((error as Error)?.message || error)}; rollback also failed: ${String(
                  (rollbackError as Error)?.message || rollbackError
                )}`
              )
            }
          }
          throw error
        }

        postToUi({
          type: 'MOTION_STYLE_UPDATED',
          created,
          style: {
            id: style.id,
            key: style.key,
            name: style.name,
            description: style.description,
            entries: style.animationEntries.map((entry) => ({
              id: entry.id,
              styleId: entry.styleId,
              name: entry.name,
              ...(entry.duration === undefined ? {} : { duration: entry.duration }),
              ...(entry.props ? { props: entry.props } : {}),
            })),
          },
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'MOTION_STYLE_SET', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'MOTION_STYLE_MOVE': {
      // @agent write: reorder a local custom animation style or one of its folders
      // @agent param id: custom animation style id to move; mutually exclusive with folder
      // @agent param folder: full slash-delimited folder name to move; mutually exclusive with id
      // @agent param after: style id or folder name to place it after; null/omitted moves it first
      try {
        requireEditor('styles.create', 'MOTION_STYLE_MOVE')
        const id = typeof msg.id === 'string' ? msg.id.trim() : ''
        const folder = typeof msg.folder === 'string' ? msg.folder.trim() : ''
        if (Boolean(id) === Boolean(folder)) throw new Error('provide exactly one of id or folder')
        if (msg.after !== undefined && msg.after !== null && typeof msg.after !== 'string') {
          throw new Error('after must be a style id, folder name, or null')
        }
        const after = typeof msg.after === 'string' ? msg.after.trim() : null

        if (id) {
          const styles = await figma.getLocalCustomAnimationStylesAsync()
          const target = styles.find((style) => style.id === id)
          if (!target) throw new Error(`no local custom animation style has id "${id}"`)
          const reference = after ? styles.find((style) => style.id === after) ?? null : null
          if (after && reference === null) throw new Error(`no local custom animation style has id "${after}"`)
          figma.moveLocalCustomAnimationStyleAfter(target, reference)
          postToUi({ type: 'MOTION_STYLE_MOVED', id, after: reference?.id ?? null })
        } else {
          figma.moveLocalCustomAnimationFolderAfter(folder, after)
          postToUi({ type: 'MOTION_STYLE_FOLDER_MOVED', folder, after })
        }
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'MOTION_STYLE_MOVE', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'SHADER_LIST': {
      // @agent read: the shaders this file can use, and the ones it is already using — ids, whether they paint or filter, and the settings each takes
      // @agent param kind: fill or effect; omitted means both
      // @agent param scope: page or document — where to look for shaders in use; page by default, none skips the scan
      try {
        const kind = typeof msg.kind === 'string' ? msg.kind.trim().toLowerCase() : ''
        if (kind !== '' && kind !== 'fill' && kind !== 'effect') {
          refuse('SHADER_LIST', 'kind must be fill or effect')
          break
        }
        const scope = typeof msg.scope === 'string' ? msg.scope.trim().toLowerCase() : 'page'
        if (!['page', 'document', 'none'].includes(scope)) {
          refuse('SHADER_LIST', 'scope must be page, document or none')
          break
        }

        const oneLine = (definitions: Shader['propertyDefinitions']): string =>
          Object.entries(definitions ?? {})
            .map(([defId, definition]) => {
              const fallback =
                definition.defaultValue === undefined
                  ? ''
                  : ` (=${typeof definition.defaultValue === 'object' ? JSON.stringify(definition.defaultValue) : definition.defaultValue})`
              return `${defId}: ${definition.type.toLowerCase()}${fallback}`
            })
            .join(' · ')

        const offered = await figma.listAvailableShaders()
        const shaders: Array<Record<string, unknown>> = offered
          .filter((shader) => kind === '' || shader.type === kind)
          .map((shader) => ({
            id: shader.id,
            name: shader.name,
            kind: shader.type,
            imported: shader.imported,
            // One line, like every other catalogue here: a property's own name, its type and
            // whatever it defaults to.
            properties: oneLine(shader.propertyDefinitions),
          }))

        // `listAvailableShaders()` answers with what the file OWNS or subscribes to, and comes
        // back empty on a file that merely has a shader on a layer — which made this command
        // report "no shaders" about a document you can see one in. What is on the canvas is
        // findable, so it is found: id, where it is used, and the setting ids it was given.
        // Those ids are what a write puts back, so an unnamed shader is still a usable one.
        const used = new Map<
          string,
          { kind: 'fill' | 'effect'; nodes: string[]; keys: Set<string>; meta: Record<string, ShaderPropertyDefinition> }
        >()
        if (scope !== 'none') {
          const note = (
            id: unknown,
            shaderKind: 'fill' | 'effect',
            node: SceneNode,
            properties: unknown,
            metadata: unknown
          ) => {
            if (typeof id !== 'string' || id === '') return
            if (kind !== '' && kind !== shaderKind) return
            const entry = used.get(id) ?? { kind: shaderKind, nodes: [], keys: new Set<string>(), meta: {} }
            if (entry.nodes.length < 10) entry.nodes.push(`${node.name} (${node.id})`)
            if (properties && typeof properties === 'object') {
              for (const key of Object.keys(properties as Record<string, unknown>)) entry.keys.add(key)
            }
            // API 1.141: an applied shader carries its own definitions, so a shader this file
            // does not offer is still named — no import needed to read what its settings are.
            if (metadata && typeof metadata === 'object') {
              Object.assign(entry.meta, metadata as Record<string, ShaderPropertyDefinition>)
            }
            used.set(id, entry)
          }
          const visit = (node: SceneNode) => {
            for (const field of ['fills', 'strokes'] as const) {
              const paints = (node as unknown as Record<string, unknown>)[field]
              if (!Array.isArray(paints)) continue
              for (const paint of paints) {
                if ((paint as Paint)?.type !== 'SHADER') continue
                const paintShader = paint as ShaderPaint
                // An animated setting is no longer among `properties` on a read (typings 1.143.0):
                // its id is taken from the node's tracks, or the catalogue would lose it.
                note(
                  paintShader.id,
                  'fill',
                  node,
                  { ...paintShader.properties, ...animatedShaderProperties(node, field, paints.indexOf(paint)) },
                  paintShader.propertyMetadata
                )
              }
            }
            const effects = (node as unknown as { effects?: readonly Effect[] }).effects
            if (Array.isArray(effects)) {
              for (const effect of effects) {
                if (effect?.type !== 'SHADER') continue
                const effectShader = effect as ShaderEffect
                note(
                  effectShader.id,
                  'effect',
                  node,
                  { ...effectShader.properties, ...animatedShaderProperties(node, 'effects', effects.indexOf(effect)) },
                  effectShader.propertyMetadata
                )
              }
            }
          }
          const pages = scope === 'document' ? figma.root.children : [figma.currentPage]
          for (const page of pages) {
            await page.loadAsync()
            await walkSceneNodes(page, visit, { includeRoot: false })
          }
        }

        const known = new Set(offered.map((shader) => shader.id))
        for (const [id, entry] of used) {
          if (known.has(id)) continue
          shaders.push({
            id,
            kind: entry.kind,
            imported: true,
            inUse: entry.nodes.length,
            usedBy: entry.nodes,
            // Named from the metadata the applied shader carries (API 1.141); where a runtime
            // supplies none, the ids are the whole answer and `named: false` says so —
            // `importShaderById` would fetch the definitions, and that is a write.
            properties: [...entry.keys]
              .map((defId) => {
                // An animated setting is missing from the applied shader's metadata as well as
                // from its properties (seen live); the catalogue entry that defines every setting
                // of this shader still names it.
                const definition =
                  entry.meta[defId] ??
                  sameShaderInCatalogue([...entry.keys], new Map(offered.map((shader) => [shader.id, shader])))?.[defId]
                if (!definition) return defId
                const fallback =
                  definition.defaultValue === undefined
                    ? ''
                    : ` (=${typeof definition.defaultValue === 'object' ? JSON.stringify(definition.defaultValue) : definition.defaultValue})`
                return `${defId} ${definition.name}: ${definition.type.toLowerCase()}${fallback}`
              })
              .join(' · '),
            named: Object.keys(entry.meta).length > 0,
          })
        }

        postToUi({ type: 'SHADERS', total: shaders.length, shaders, scanned: scope })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'SHADER_LIST', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'STYLE_LIST': {
      // @agent read: the file's own styles — paint, text, effect, grid and custom animation — with what each one holds
      // @agent param kind: paint, text, effect, grid or animation; omitted means all five
      // @agent param query: a name substring
      // @agent param limit: how many styles come back — 100 by default, 500 at most
      try {
        const kinds = typeof msg.kind === 'string' ? [msg.kind.trim().toLowerCase() as StyleKind] : [...STYLE_KINDS]
        const unknown = kinds.filter((kind) => !STYLE_KINDS.includes(kind))
        if (unknown.length > 0) {
          refuse('STYLE_LIST', `kind must be one of: ${STYLE_KINDS.join(', ')}`)
          break
        }
        const query = typeof msg.query === 'string' ? msg.query.trim().toLowerCase() : ''
        const limit = Math.min(Math.max(msg.limit ?? 100, 1), 500)

        const styles: Array<Record<string, unknown>> = []
        for (const kind of kinds) {
          for (const style of await localStyles(kind)) {
            if (query !== '' && !style.name.toLowerCase().includes(query)) continue
            styles.push({
              id: style.id,
              key: style.key,
              name: style.name,
              kind,
              holds: await describeStyle(style, describePaints, describeEffects, describeGrids),
              // A custom animation style is its entries and nothing else, and the one-line form
              // names them without saying what each was set to. The order is the order they run
              // in, and the props are what MOTION_STYLE_SET takes back.
              ...(style.type === 'CUSTOM_ANIMATION'
                ? {
                    animations: style.animationEntries.map((entry) => ({
                      id: entry.id,
                      style: entry.styleId,
                      name: entry.name,
                      ...(entry.duration === undefined ? {} : { duration: entry.duration }),
                      ...(entry.props && Object.keys(entry.props).length > 0 ? { props: entry.props } : {}),
                    })),
                  }
                : {}),
              ...(style.description ? { description: style.description } : {}),
            })
          }
        }
        postToUi({
          type: 'STYLES',
          total: styles.length,
          truncated: styles.length > limit,
          styles: styles.slice(0, limit),
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'STYLE_LIST', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'STYLE_MAKE': {
      // @agent write: create a style, or update one of the same name
      // @agent param as: paint, text, effect or grid — custom animation styles are made with MOTION_STYLE_SET
      // @agent param from: read what the style should hold off this node — the usual way one is made, since the layer is already right
      // @agent param paints: for a paint style, the same fill vocabulary NODE_SET takes: "#RRGGBB" or a CSS colour like "oklch(70% 0.2 140)", { variable }, { gradient }, { image }, or a list
      // @agent param text: for a text style, { fontName: { family, style?, variationSettings? }, fontSize, lineHeight?, letterSpacing?, textCase?, textDecoration? } — variationSettings names a variable font's axes, like { wght: 550 }
      // @agent param effects: for an effect style, the same effects vocabulary NODE_SET takes
      // @agent param grid: for a grid style, the same grid vocabulary NODE_SET takes — [{ columns: 12, gutter: 16, margin: 24 }]
      // @agent param name: what the style is called — an existing style of the same name and kind is updated rather than duplicated
      // @agent param description: the style's description, which is what a designer reads in the panel
      try {
        requireEditor('styles.create', 'STYLE_MAKE')
          const kind = typeof msg.as === 'string' ? (msg.as.trim().toLowerCase() as StyleKind) : ('' as StyleKind)
        if (kind === 'animation') {
          refuse('STYLE_MAKE', 'custom animation styles are created and updated with MOTION_STYLE_SET')
          break
        }
        if (!STYLE_KINDS.includes(kind)) {
          refuse('STYLE_MAKE', `as must be one of: ${STYLE_KINDS.filter((one) => one !== 'animation').join(', ')}`)
          break
        }
        const name = typeof msg.name === 'string' ? msg.name.trim() : ''
        if (name === '') {
          refuse('STYLE_MAKE', 'name must be a non-empty string')
          break
        }

        // What the style should hold: from a node, or from the vocabulary.
        let source: SceneNode | null = null
        if (typeof msg.from === 'string') {
          const node = await figma.getNodeByIdAsync(msg.from)
          if (!node || !('type' in node)) {
            refuse('STYLE_MAKE', `no node with id ${msg.from}`)
            break
          }
          source = node as SceneNode
        }

        const existing = (await localStyles(kind)).find((style) => style.name === name) ?? null
        const style =
          existing ??
          (kind === 'paint'
            ? figma.createPaintStyle()
            : kind === 'text'
              ? figma.createTextStyle()
              : kind === 'effect'
                ? figma.createEffectStyle()
                : figma.createGridStyle())
        style.name = name
        if (typeof msg.description === 'string') style.description = msg.description

        if (kind === 'paint') {
          const paints = source
            ? ((source as unknown as { fills?: Paint[] }).fills ?? [])
            : (await applyToScratch(msg.paints, 'paints')).fills
          ;(style as PaintStyle).paints = paints as Paint[]
        } else if (kind === 'effect') {
          const effects = source
            ? ((source as unknown as { effects?: Effect[] }).effects ?? [])
            : (await applyToScratch(msg.effects, 'effects')).effects
          ;(style as EffectStyle).effects = effects as Effect[]
        } else if (kind === 'grid') {
          const grids = source
            ? ((source as unknown as { layoutGrids?: LayoutGrid[] }).layoutGrids ?? [])
            : (await applyToScratch(msg.grid, 'grid')).grids
          ;(style as GridStyle).layoutGrids = grids as LayoutGrid[]
        } else {
          const from = source?.type === 'TEXT' ? source : null
          if (!from && msg.text === undefined) {
            refuse('STYLE_MAKE', 'a text style needs `from` naming a TEXT node, or `text` describing it')
            break
          }
          const text = style as TextStyle
          if (from) {
            if (from.fontName === figma.mixed) {
              refuse('STYLE_MAKE', `${from.name} has more than one font — a style cannot hold mixed text`)
              break
            }
            await figma.loadFontAsync(from.fontName as FontName)
            text.fontName = from.fontName as FontName
            text.fontSize = from.fontSize as number
            text.lineHeight = from.lineHeight as LineHeight
            text.letterSpacing = from.letterSpacing as LetterSpacing
            text.textCase = from.textCase as TextCase
            text.textDecoration = from.textDecoration as TextDecoration
            // Mixed paragraph settings are possible on a node and impossible in a style, so
            // only a single value is carried over.
            if (typeof from.paragraphSpacing === 'number') text.paragraphSpacing = from.paragraphSpacing
            if (typeof from.paragraphIndent === 'number') text.paragraphIndent = from.paragraphIndent
          } else {
            const wanted = msg.text as Record<string, unknown>
            const font = planFont(wanted.fontName, 'text.fontName', (message) => refuse('STYLE_MAKE', message))
            if (!font) break
            await figma.loadFontAsync(font)
            // One type for reading and writing in the typings; the API itself takes the style-less
            // input and resolves the face from the axes.
            text.fontName = font as FontName
            if (typeof wanted.fontSize === 'number') text.fontSize = wanted.fontSize
            if (wanted.lineHeight !== undefined) {
              text.lineHeight =
                wanted.lineHeight === 'AUTO' ? { unit: 'AUTO' } : { value: wanted.lineHeight as number, unit: 'PIXELS' }
            }
            if (typeof wanted.letterSpacing === 'number') {
              text.letterSpacing = { value: wanted.letterSpacing, unit: 'PIXELS' }
            }
            if (typeof wanted.textCase === 'string') text.textCase = wanted.textCase as TextCase
            if (typeof wanted.textDecoration === 'string') text.textDecoration = wanted.textDecoration as TextDecoration
          }
        }

        figma.commitUndo()
        figma.notify(
          nativeLocale.russian
            ? `${existing ? 'Обновлён' : 'Создан'} стиль «${style.name}»`
            : `${existing ? 'Updated' : 'Created'} style "${style.name}"`)
        postToUi({
          type: 'STYLE_MADE',
          updated: existing !== null,
          style: {
            id: style.id,
            key: style.key,
            name: style.name,
            kind,
            holds: await describeStyle(style, describePaints, describeEffects, describeGrids),
          },
        })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify((nativeLocale.russian ? 'Ошибка стиля: ' : 'Style failed: ') + message, { error: true })
        postToUi({ type: 'CANVAS_ERROR', command: 'STYLE_MAKE', message })
      }
      break
    }
    case 'STYLE_REMOVE': {
      // @agent write: delete a local style. Layers that followed it keep the values it gave them
      // @agent param name: its name, id or key — the same way every other style is named here
      // @agent param kind: paint, text, effect, grid or animation — a name alone is ambiguous across kinds
      try {
        const kind = typeof msg.kind === 'string' ? (msg.kind.trim().toLowerCase() as StyleKind) : ('' as StyleKind)
        if (!STYLE_KINDS.includes(kind)) {
          refuse('STYLE_REMOVE', `kind must be one of: ${STYLE_KINDS.join(', ')}`)
          break
        }
        const style = await styleFor(String(msg.name), kind)
        if (style.remote) {
          refuse('STYLE_REMOVE', `"${style.name}" belongs to a library — it can only be removed where it is published`)
          break
        }
        const name = style.name
        style.remove()
        figma.commitUndo()
        figma.notify(
          nativeLocale.russian
            ? `Удалён стиль «${name}»`
            : `Removed style "${name}"`)
        postToUi({ type: 'STYLE_REMOVED', name, kind })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        postToUi({ type: 'CANVAS_ERROR', command: 'STYLE_REMOVE', message })
      }
      break
    }
    case 'STYLE_MOVE': {
      // @agent write: reorder local styles in the panel — one style after another, or a whole folder after another folder
      // @agent param kind: paint, text, effect or grid — custom animation styles are reordered with MOTION_STYLE_MOVE
      // @agent param name: the style to move — its name, id or key. Give this, or folder
      // @agent param after: the style it should follow, from the same folder; null or "" puts it first
      // @agent param folder: the folder to move instead of a style, by its full path ("Brand/Primary")
      // @agent param afterFolder: the sibling folder it should follow; null or "" puts it first in its parent
      try {
        requireEditor('styles.create', 'STYLE_MOVE')
        const kind = typeof msg.kind === 'string' ? (msg.kind.trim().toLowerCase() as StyleKind) : ('' as StyleKind)
        if (kind === 'animation') {
          refuse('STYLE_MOVE', 'custom animation styles are reordered with MOTION_STYLE_MOVE')
          break
        }
        if (!STYLE_KINDS.includes(kind)) {
          refuse('STYLE_MOVE', `kind must be one of: ${STYLE_KINDS.filter((one) => one !== 'animation').join(', ')}`)
          break
        }
        const hasName = typeof msg.name === 'string' && msg.name.trim() !== ''
        const hasFolder = typeof msg.folder === 'string' && msg.folder.trim() !== ''
        if (hasName === hasFolder) {
          refuse('STYLE_MOVE', 'give name (a style to move) or folder (a folder to move) — exactly one')
          break
        }
        // Figma has one pair of methods per kind and no generic one; the table is the whole mapping.
        const MOVES = {
          paint: [figma.moveLocalPaintStyleAfter, figma.moveLocalPaintFolderAfter],
          text: [figma.moveLocalTextStyleAfter, figma.moveLocalTextFolderAfter],
          effect: [figma.moveLocalEffectStyleAfter, figma.moveLocalEffectFolderAfter],
          grid: [figma.moveLocalGridStyleAfter, figma.moveLocalGridFolderAfter],
        } as const
        const [moveStyle, moveFolder] = MOVES[kind]
        if (hasFolder) {
          const folder = (msg.folder as string).trim()
          const afterFolder = typeof msg.afterFolder === 'string' && msg.afterFolder.trim() !== '' ? msg.afterFolder.trim() : null
          ;(moveFolder as (target: string, reference: string | null) => void).call(figma, folder, afterFolder)
          figma.commitUndo()
          postToUi({ type: 'STYLE_MOVED', kind, folder, after: afterFolder })
          break
        }
        const style = await styleFor(msg.name as string, kind)
        const reference = typeof msg.after === 'string' && msg.after.trim() !== '' ? await styleFor(msg.after, kind) : null
        if (style.remote || reference?.remote) {
          refuse('STYLE_MOVE', `"${(style.remote ? style : reference!).name}" belongs to a library — only local styles have an order here`)
          break
        }
        ;(moveStyle as (target: BaseStyle, reference: BaseStyle | null) => void).call(figma, style, reference)
        figma.commitUndo()
        // The order as it now stands, so the caller sees where it landed without a second read.
        const order = (await localStyles(kind)).map((s) => s.name)
        postToUi({ type: 'STYLE_MOVED', kind, name: style.name, after: reference?.name ?? null, order })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        postToUi({ type: 'CANVAS_ERROR', command: 'STYLE_MOVE', message })
      }
      break
    }
    case 'FLOW_LIST': {
      // @agent read: the prototype's starting points on a page — the named flows a designer sees in the Prototype panel
      // @agent param pageId: the page to read instead of the current one
      try {
        const page = msg.pageId ? await figma.getNodeByIdAsync(msg.pageId) : figma.currentPage
        if (!page || page.type !== 'PAGE') {
          refuse('FLOW_LIST', `no page with id ${msg.pageId}`)
          break
        }
        await (page as PageNode).loadAsync()
        const flows = []
        for (const point of (page as PageNode).flowStartingPoints) {
          const node = await figma.getNodeByIdAsync(point.nodeId).catch(() => null)
          flows.push({ name: point.name, node: point.nodeId, frame: node?.name ?? '(missing)' })
        }
        postToUi({ type: 'FLOWS', page: { id: page.id, name: page.name }, flows })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'FLOW_LIST', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'FLOW_SET': {
      // @agent write: name the prototype's starting points on a page — this is what makes a set of frames read as "Onboarding" in the Prototype panel
      // @agent param flows: an array of { node: "<frame id>", name: "Onboarding" }, in order; the first is the one the play button opens. [] removes them all
      // @agent param pageId: the page the flow belongs to, when it is not the current one
      try {
        const rows = Array.isArray(msg.flows) ? msg.flows : null
        if (!rows) {
          refuse('FLOW_SET', 'flows must be an array of { node, name } — [] removes every starting point')
          break
        }
        const page = msg.pageId ? await figma.getNodeByIdAsync(msg.pageId) : figma.currentPage
        if (!page || page.type !== 'PAGE') {
          refuse('FLOW_SET', `no page with id ${msg.pageId}`)
          break
        }
        await (page as PageNode).loadAsync()

        const points: Array<{ nodeId: string; name: string }> = []
        const problems: string[] = []
        for (const [index, row] of rows.entries()) {
          const entry = row as { node?: unknown; name?: unknown }
          if (typeof entry?.node !== 'string' || typeof entry?.name !== 'string' || entry.name.trim() === '') {
            problems.push(`flows[${index}] must be { node: "<id>", name: "<flow name>" }`)
            continue
          }
          const node = await figma.getNodeByIdAsync(entry.node).catch(() => null)
          // Figma takes a starting point on anything and shows it on nothing: only a top-level
          // frame is a screen a prototype can open.
          if (!node || node.type !== 'FRAME' || node.parent?.type !== 'PAGE') {
            problems.push(`flows[${index}]: ${entry.node} is not a top-level frame on this page`)
            continue
          }
          points.push({ nodeId: entry.node, name: entry.name.trim() })
        }
        if (problems.length > 0) {
          refuse('FLOW_SET', problems.join(' · '))
          break
        }

        const before = (page as PageNode).flowStartingPoints.map((point) => point.name)
        ;(page as PageNode).flowStartingPoints = points
        figma.commitUndo()
        figma.notify(
          nativeLocale.russian
            ? points.length === 0 ? 'Начальные точки удалены' : `Начальных точек: ${points.length}`
            : points.length === 0 ? 'Starting points cleared' : `${points.length} starting point(s)`)
        postToUi({
          type: 'FLOWS',
          page: { id: page.id, name: page.name },
          before,
          flows: points.map((point) => ({ name: point.name, node: point.nodeId })),
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'FLOW_SET', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'PAGE_LIST': {
      // @agent read: the pages of this file, and which one is open
      postToUi({
        type: 'PAGES',
        current: figma.currentPage.id,
        pages: await Promise.all(
          figma.root.children.map(async (page) => ({
            id: page.id,
            name: page.name,
            current: page.id === figma.currentPage.id,
            // A divider is a page in the list and nothing on the canvas — a section heading in the
            // pages panel. Without the flag it read as an empty page called "———".
            ...(page.isPageDivider ? { divider: true } : {}),
            // The canvas colour behind everything, and the one the prototype is shown on.
            background: await describePaints(page.backgrounds),
            // Figma's default is transparent black, which shows nothing and is not worth a line.
            ...(page.prototypeBackgrounds.some((paint) => paint.visible !== false && (paint.opacity ?? 1) > 0)
              ? { prototypeBackground: await describePaints(page.prototypeBackgrounds) }
              : {}),
          }))
        ),
        // How the file's colours are interpreted — sRGB, Display P3 or legacy.
        colorProfile: figma.root.documentColorProfile,
      })
      break
    }
    case 'PAGE_CREATE': {
      // @agent write: add a page — where a new flow goes
      // @agent param activate: true also opens it; left out, the designer's view does not move and NODE_CREATE reaches the new page through parent: "<id>"
      // @agent param name: what the new page is called; with divider: true, the divider's label (omitted, Figma's own line)
      // @agent param divider: true makes a divider — a heading in the pages list that holds no canvas, how a long file is split into sections
      const name = typeof msg.name === 'string' ? msg.name.trim() : ''
      if (name === '' && msg.divider !== true) {
        refuse('PAGE_CREATE', 'name must be a non-empty string')
        break
      }
      if (msg.divider === true && msg.activate === true) {
        refuse('PAGE_CREATE', 'a divider has no canvas to open — leave activate out')
        break
      }
      const page = msg.divider === true ? figma.createPageDivider(name === '' ? undefined : name) : figma.createPage()
      if (msg.divider !== true) page.name = name
      if (msg.activate === true) await figma.setCurrentPageAsync(page)
      figma.commitUndo()
      figma.notify(
        nativeLocale.russian
          ? msg.divider === true ? 'Разделитель страниц создан' : `Создана страница «${page.name}»`
          : msg.divider === true ? 'Page divider created' : `Page "${page.name}" created`)
      postToUi({
        type: 'PAGE_CREATED',
        page: { id: page.id, name: page.name, ...(page.isPageDivider ? { divider: true } : {}) },
        current: figma.currentPage.id,
      })
      break
    }
    case 'SELECTION_COLORS': {
      // @agent read: the colours the designer's selection uses — Figma's own "Selection colors", with the styles and tokens behind them
      const colours = figma.getSelectionColors()
      if (!colours) {
        postToUi({ type: 'SELECTION_COLORS', selection: 0, paints: [], styles: [] })
        break
      }
      const paints: unknown[] = []
      for (const paint of colours.paints) paints.push(await readPaintsForWrite([paint], variableNameOf))
      postToUi({
        type: 'SELECTION_COLORS',
        selection: figma.currentPage.selection.length,
        // One entry per distinct paint, in the shape `fill` takes: a bound one reads `var:<token>`,
        // a raw one its hex — the raw ones are exactly what a recolour cannot reach.
        paints,
        styles: colours.styles.map((style) => ({ id: style.id, name: style.name })),
      })
      break
    }
    case 'FILE_THUMBNAIL': {
      // @agent read: which frame is the file's cover in the file browser — null means Figma picks one itself
      const node = await figma.getFileThumbnailNodeAsync()
      postToUi({ type: 'FILE_THUMBNAIL', node: node ? { id: node.id, name: node.name, type: node.type } : null })
      break
    }
    case 'FILE_THUMBNAIL_SET': {
      // @agent write: make a frame the file's cover in the file browser, or hand the choice back to Figma
      // @agent param nodeId: a frame, component, component set or section; null restores Figma's default
      try {
        const before = await figma.getFileThumbnailNodeAsync()
        type Cover = FrameNode | ComponentNode | ComponentSetNode | SectionNode
        let target: Cover | null = null
        if (msg.nodeId !== null) {
          const node = typeof msg.nodeId === 'string' ? await figma.getNodeByIdAsync(msg.nodeId) : null
          if (!node) throw new Error(`no node ${JSON.stringify(msg.nodeId)} — pass an id, or null for the default`)
          if (!['FRAME', 'COMPONENT', 'COMPONENT_SET', 'SECTION'].includes(node.type)) {
            throw new Error(`a ${node.type} cannot be the cover — a frame, component, component set or section can`)
          }
          target = node as unknown as Cover
        }
        await figma.setFileThumbnailNodeAsync(target)
        figma.commitUndo()
        const after = await figma.getFileThumbnailNodeAsync()
        const brief = (node: { id: string; name: string } | null) => (node ? { id: node.id, name: node.name } : null)
        postToUi({ type: 'FILE_THUMBNAIL', before: brief(before), node: brief(after), verified: (after?.id ?? null) === ((target as Cover | null)?.id ?? null) })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'FILE_THUMBNAIL_SET', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'UNDO': {
      // @agent write: take back the last change — Cmd+Z, for an agent. Every write here closes its own undo step, so this undoes the most recent one; if the designer has worked since, it undoes theirs instead, so read before you reach for it
      figma.triggerUndo()
      figma.notify(
        nativeLocale.russian
          ? 'Действие отменено'
          : 'Undone')
      postToUi({ type: 'UNDONE' })
      break
    }
    case 'PAGE_SET': {
      // @agent write: rename a page, change the canvas colour behind it or the one its prototype is shown on, or set its ruler guides
      // @agent param pageId: the page to change; omitted, the open one
      // @agent param name: the page's new name
      // @agent param background: the canvas colour, "#RRGGBB" — the same words a fill takes
      // @agent param prototypeBackground: the colour the prototype is presented on
      // @agent param guides: [{ axis: "X" | "Y", offset }] on the page itself; [] removes them
      try {
        const page = msg.pageId ? await figma.getNodeByIdAsync(msg.pageId) : figma.currentPage
        if (!page || page.type !== 'PAGE') {
          refuse('PAGE_SET', `no page with id ${msg.pageId}`)
          break
        }
        const plan = planProps({
          ...(msg.background === undefined ? {} : { fill: msg.background }),
          ...(msg.guides === undefined ? {} : { guides: msg.guides }),
        })
        const backdrop = msg.prototypeBackground === undefined ? null : planProps({ fill: msg.prototypeBackground })
        const problems = [...plan.problems, ...(backdrop?.problems ?? []).map((one) => one.replace('props.fill', 'prototypeBackground'))]
        if (msg.name !== undefined && (typeof msg.name !== 'string' || msg.name.trim() === '')) problems.push('name must be a non-empty string')
        if (problems.length > 0) {
          refuse('PAGE_SET', problems.join(' · '))
          break
        }
        const before = { name: page.name, background: await describePaints(page.backgrounds) }
        if (typeof msg.name === 'string') page.name = msg.name.trim()
        for (const step of plan.steps) {
          if (step.step === 'paint') page.backgrounds = await buildPaints(step.ref)
          if (step.step === 'assign' && step.property === 'guides') page.guides = step.value as Guide[]
        }
        const shown = backdrop?.steps.find((step) => step.step === 'paint')
        if (shown && shown.step === 'paint') page.prototypeBackgrounds = await buildPaints(shown.ref)
        figma.commitUndo()
        postToUi({
          type: 'PAGE_SET_DONE',
          page: { id: page.id, name: page.name },
          before,
          after: {
            name: page.name,
            background: await describePaints(page.backgrounds),
            prototypeBackground: await describePaints(page.prototypeBackgrounds),
            guides: page.guides.length,
          },
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'PAGE_SET', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'VIEWPORT': {
      // @agent read: where the designer is looking — the centre, the zoom and the rectangle of canvas on screen
      const view = figma.viewport
      postToUi({
        type: 'VIEWPORT',
        page: { id: figma.currentPage.id, name: figma.currentPage.name },
        center: { x: Math.round(view.center.x), y: Math.round(view.center.y) },
        zoom: Math.round(view.zoom * 1000) / 1000,
        bounds: {
          x: Math.round(view.bounds.x),
          y: Math.round(view.bounds.y),
          width: Math.round(view.bounds.width),
          height: Math.round(view.bounds.height),
        },
      })
      break
    }
    case 'VIEWPORT_SET': {
      // @agent write: move the designer's view — fit some nodes, or put a point in the middle at a zoom. Nothing in the document changes; the designer's screen does
      // @agent param nodes: ids to fit on screen — Figma's own "zoom to selection"
      // @agent param center: { x, y } on the canvas to put in the middle
      // @agent param zoom: 1 is 100%; 0.5 shows twice as much
      try {
        if (msg.nodes !== undefined) {
          const targets = await nodesFrom(msg.nodes)
          if (targets.length === 0) {
            refuse('VIEWPORT_SET', 'nodes named nothing')
            break
          }
          figma.viewport.scrollAndZoomIntoView(targets)
        }
        if (msg.center !== undefined) {
          const point = msg.center as { x?: unknown; y?: unknown }
          if (typeof point?.x !== 'number' || typeof point?.y !== 'number') {
            refuse('VIEWPORT_SET', 'center must be { x, y }')
            break
          }
          figma.viewport.center = { x: point.x, y: point.y }
        }
        if (msg.zoom !== undefined) {
          if (typeof msg.zoom !== 'number' || !(msg.zoom > 0)) {
            refuse('VIEWPORT_SET', 'zoom must be a number above 0 — 1 is 100%')
            break
          }
          figma.viewport.zoom = msg.zoom
        }
        postToUi({
          type: 'VIEWPORT',
          page: { id: figma.currentPage.id, name: figma.currentPage.name },
          center: { x: Math.round(figma.viewport.center.x), y: Math.round(figma.viewport.center.y) },
          zoom: Math.round(figma.viewport.zoom * 1000) / 1000,
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'VIEWPORT_SET', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'STORAGE_KEYS': {
      // @agent read: what this plugin keeps on this machine (clientStorage) — the keys and how big each is, never the values, which can hold a module's secrets
      const keys = await figma.clientStorage.keysAsync()
      const rows = []
      for (const key of keys.sort()) {
        const value = await figma.clientStorage.getAsync(key)
        rows.push({ key, bytes: value === undefined ? 0 : (JSON.stringify(value)?.length ?? 0) })
      }
      postToUi({ type: 'STORAGE_KEYS', keys: rows })
      break
    }
    case 'STORAGE_REMOVE': {
      // @agent write: forget some of what this plugin keeps on this machine — saved settings, panel size, installed modules. Cannot be undone
      // @agent param keys: the keys to delete, as STORAGE_KEYS lists them
      const keys = Array.isArray(msg.keys) ? msg.keys.map(String) : typeof msg.keys === 'string' ? [msg.keys] : []
      if (keys.length === 0) {
        refuse('STORAGE_REMOVE', 'name the keys to remove — STORAGE_KEYS lists them')
        break
      }
      const known = new Set(await figma.clientStorage.keysAsync())
      const missing = keys.filter((key) => !known.has(key))
      if (missing.length > 0) {
        refuse('STORAGE_REMOVE', `no such key: ${missing.join(', ')}`)
        break
      }
      for (const key of keys) await figma.clientStorage.deleteAsync(key)
      // The modules live in memory too; what was just forgotten on disk must not keep running.
      if (keys.includes(MODULES_KEY)) await loadUserModules()
      postToUi({ type: 'STORAGE_REMOVED', keys })
      break
    }
    case 'UI_POSITION': {
      // @agent read: where the plugin's own window sits, and move it — panel chrome, nothing in the document
      // @agent param x: left edge in the canvas's window space, pixels; give x and y together
      // @agent param y: top edge in the same space
      if (msg.x !== undefined || msg.y !== undefined) {
        if (typeof msg.x !== 'number' || typeof msg.y !== 'number') {
          refuse('UI_POSITION', 'give x and y together, both numbers')
          break
        }
        figma.ui.reposition(msg.x, msg.y)
      }
      const at = figma.ui.getPosition()
      postToUi({
        type: 'UI_POSITION',
        window: { x: Math.round(at.windowSpace.x), y: Math.round(at.windowSpace.y) },
        canvas: { x: Math.round(at.canvasSpace.x), y: Math.round(at.canvasSpace.y) },
      })
      break
    }
    case 'CHANGES_WATCH': {
      // @agent read: start or stop recording what changes on the open page and in the styles — by the designer, by collaborators, by this plugin — so CHANGES_READ can say what happened since
      // @agent param on: true starts (and survives page switches), false stops and forgets
      // @agent param document: true listens to EVERY page instead of the open one — Figma has to load all pages first, which on a large file takes a while
      if (msg.on === true) await watchChanges(msg.document === true)
      else unwatchChanges()
      postToUi({
        type: 'CHANGES_WATCH',
        on: changeWatch.on,
        scope: changeWatch.document ? 'document' : 'open page',
        recorded: changeWatch.log.length,
        next: changeWatch.seq,
      })
      break
    }
    case 'SELECTION_SET': {
      // @agent write: select layers for the designer, or a stretch of characters inside a text — the designer's selection changes, the document does not
      // @agent param nodes: ids to select, all on one page (Figma's rule); the view moves to that page if needed. [] clears the selection
      // @agent param text: { node, start, end } selects characters inside a text layer instead
      try {
        if (msg.text !== undefined) {
          const asked = msg.text as { node?: unknown; start?: unknown; end?: unknown }
          const text = typeof asked?.node === 'string' ? await figma.getNodeByIdAsync(asked.node) : null
          if (!text || text.type !== 'TEXT') {
            refuse('SELECTION_SET', 'text.node must be the id of a TEXT layer')
            break
          }
          const start = asked.start
          const end = asked.end
          if (typeof start !== 'number' || typeof end !== 'number' || start < 0 || end < start || end > text.characters.length) {
            refuse('SELECTION_SET', `text.start and text.end must sit within its ${text.characters.length} character(s)`)
            break
          }
          const page = pageOf(text)
          if (page && page !== figma.currentPage) await figma.setCurrentPageAsync(page)
          figma.currentPage.selectedTextRange = { node: text, start, end }
          postToUi({ type: 'SELECTED', text: { node: text.id, start, end, characters: text.characters.slice(start, end) } })
          break
        }
        const targets = Array.isArray(msg.nodes) && msg.nodes.length === 0 ? [] : await nodesFrom(msg.nodes ?? [])
        const pages = new Set(targets.map((node) => pageOf(node)))
        if (pages.size > 1) {
          refuse('SELECTION_SET', 'a selection lives on one page — these nodes are on several')
          break
        }
        const [page] = [...pages]
        if (page && page !== figma.currentPage) await figma.setCurrentPageAsync(page)
        figma.currentPage.selection = targets
        postToUi({ type: 'SELECTED', page: figma.currentPage.name, nodes: targets.map((node) => ({ id: node.id, name: node.name })) })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'SELECTION_SET', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'VARIABLE_SUGGEST': {
      // @agent read: which variables Figma itself thinks a layer's hard-coded values are — per field, the tokens whose value matches. The shortest way from loose numbers and colours to bound ones
      // @agent param nodes: ids to ask about; omitted, the current selection
      // @agent cost: Figma answers this from its servers — about 30 s per node cold, under 100 ms warm, and a 10 s "unable to establish connection" when offline
      try {
        const targets = await nodesFrom(msg.nodes)
        if (targets.length === 0) {
          refuse('VARIABLE_SUGGEST', 'name some nodes, or select something')
          break
        }
        // A suggestion from a library the file has not imported yet has no variable here to name,
        // and its id is not its key either: the hex in `VariableID:<hex>/<n>` is the LIBRARY's,
        // shared by every variable in it (seen live). So it stays an id, said to be one.
        const names = new Map<string, string>()
        let unnamed = 0
        const nameOf = async (alias: VariableAlias) => {
          if (!names.has(alias.id)) {
            const variable = await figma.variables.getVariableByIdAsync(alias.id).catch(() => null)
            if (!variable) unnamed++
            names.set(alias.id, variable?.name ?? alias.id)
          }
          return names.get(alias.id)!
        }
        const rows = []
        for (const node of targets) {
          const inferred =
            (node as SceneNode & { inferredVariables?: Record<string, VariableAlias[] | VariableAlias[][]> }).inferredVariables ?? {}
          const fields: Record<string, unknown> = {}
          const bag = node as unknown as Record<string, unknown>
          for (const [field, found] of Object.entries(inferred)) {
            // Figma answers for every field, a zero padding matched against every zero token among
            // them; only a value the layer actually has is worth a suggestion.
            if (field === '' || (field !== 'fills' && field !== 'strokes' && !bag[field])) continue
            // A stroke weight with no stroke to weigh is the default 1, not a design decision.
            if (/^stroke.*Weight$/.test(field) && !(Array.isArray(bag.strokes) && bag.strokes.length > 0)) continue
            // Paints answer per paint — fills[0] has its own candidates — everything else per field.
            if (field === 'fills' || field === 'strokes') {
              const perPaint = []
              for (const one of found as VariableAlias[][]) perPaint.push(await Promise.all(one.map(nameOf)))
              if (perPaint.some((one) => one.length > 0)) fields[field] = perPaint
            } else if ((found as VariableAlias[]).length > 0) fields[field] = await Promise.all((found as VariableAlias[]).map(nameOf))
          }
          rows.push({ node: node.id, name: node.name, suggestions: fields })
        }
        postToUi({
          type: 'VARIABLE_SUGGESTIONS',
          nodes: rows,
          ...(unnamed > 0 ? { unnamed: `${unnamed} suggestion(s) are library variables this file has not imported — shown by id` } : {}),
        })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'VARIABLE_SUGGEST', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'CHANGES_READ': {
      // @agent read: what changed since a point — node creations, deletions and property changes on the watched pages, and style changes — each with who made it (LOCAL is this machine, REMOTE a collaborator)
      // @agent param since: the `next` number a previous read or CHANGES_WATCH answered; omitted, everything still held (the last 1000)
      // @agent param limit: how many entries, newest last; 200 by default
      // @agent param origin: LOCAL or REMOTE to keep only one side
      if (!changeWatch.on && changeWatch.log.length === 0) {
        refuse('CHANGES_READ', 'nothing is being recorded — CHANGES_WATCH with on: true first')
        break
      }
      const since = typeof msg.since === 'number' ? msg.since : 0
      const limit = Math.min(Math.max(msg.limit ?? 200, 1), 1000)
      const origin = typeof msg.origin === 'string' ? msg.origin.toUpperCase() : null
      const kept = changeWatch.log.filter((entry) => entry.seq >= since && (!origin || entry.origin === origin))
      const shown = kept.slice(-limit)
      postToUi({
        type: 'CHANGES',
        watching: changeWatch.on,
        next: changeWatch.seq,
        total: kept.length,
        ...(kept.length > shown.length ? { truncated: kept.length - shown.length } : {}),
        // Older entries than the window holds are gone; saying so beats a silent gap.
        ...(since > 0 && changeWatch.log.length > 0 && changeWatch.log[0].seq > since ? { lost: changeWatch.log[0].seq - since } : {}),
        changes: shown,
      })
      break
    }

    /* ---- Dev Mode ---- */

    case 'DEV_LINK_LIST': {
      // @agent read: the links to code a designer left on nodes — what Dev Mode shows under "Links"
      // @agent param nodes: ids to read; omitted, the current selection
      // @agent param includeChildren: also the links on everything inside, each answered with the node it sits on
      try {
        const targets = await nodesFrom(msg.nodes)
        if (targets.length === 0) {
          refuse('DEV_LINK_LIST', 'name some nodes, or select something')
          break
        }
        const rows = []
        for (const node of targets) {
          const links = await node.getDevResourcesAsync(
            msg.includeChildren === true ? { includeChildren: true } : undefined
          )
          rows.push({
            node: node.id,
            name: node.name,
            links: links.map((link) => ({
              url: link.url,
              name: link.name,
              // Whose link it is: a link on a component shows up on every instance, and a caller
              // that cannot tell them apart would try to delete one from the wrong node.
              ...(link.nodeId !== node.id ? { on: link.nodeId } : {}),
              ...(link.inheritedNodeId ? { inheritedFrom: link.inheritedNodeId } : {}),
            })),
          })
        }
        postToUi({ type: 'DEV_LINKS', total: rows.reduce((sum, row) => sum + row.links.length, 0), nodes: rows })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'DEV_LINK_LIST', message: String((error as Error)?.message || error) })
      }
      break
    }

    case 'DEV_LINK_SET': {
      // @agent write: put a link to code on a node, rename it, or take it off — the other half of a handoff, from the design side
      // @agent param nodes: ids to change; omitted, the current selection
      // @agent param add: [{ url, name? }] — the URL is the identity, so adding the same URL twice is one link
      // @agent param edit: [{ url, newUrl?, name? }] — name the link as it stands, then say what changes
      // @agent param remove: ["<url>"] — by URL, for the same reason
      try {
        const targets = await nodesFrom(msg.nodes)
        if (targets.length === 0) {
          refuse('DEV_LINK_SET', 'name some nodes, or select something')
          break
        }
        const plan = planDevLinks(msg)
        if (plan.problems.length > 0) {
          refuse('DEV_LINK_SET', plan.problems.join(' · '))
          break
        }

        const rows = []
        for (const node of targets) {
          const done: Array<Record<string, unknown>> = []
          for (const link of plan.add) {
            try {
              await node.addDevResourceAsync(link.url, link.name)
              done.push({ added: link.url, ...(link.name ? { name: link.name } : {}) })
            } catch (error) {
              done.push({ added: link.url, ok: false, error: String((error as Error)?.message || error) })
            }
          }
          for (const link of plan.edit) {
            try {
              await node.editDevResourceAsync(link.url, {
                ...(link.newUrl ? { url: link.newUrl } : {}),
                ...(link.name ? { name: link.name } : {}),
              })
              done.push({ edited: link.url, ...(link.newUrl ? { to: link.newUrl } : {}) })
            } catch (error) {
              done.push({ edited: link.url, ok: false, error: String((error as Error)?.message || error) })
            }
          }
          for (const url of plan.remove) {
            try {
              await node.deleteDevResourceAsync(url)
              done.push({ removed: url })
            } catch (error) {
              done.push({ removed: url, ok: false, error: String((error as Error)?.message || error) })
            }
          }
          // Read back rather than reported from the request: what the node holds now is the answer.
          const links = await node.getDevResourcesAsync()
          rows.push({
            node: node.id,
            name: node.name,
            done,
            links: links.filter((link) => link.nodeId === node.id).map((link) => ({ url: link.url, name: link.name })),
          })
        }
        figma.commitUndo()
        const failed = rows.reduce(
          (sum, row) => sum + row.done.filter((entry) => (entry as { ok?: boolean }).ok === false).length,
          0
        )
        figma.notify(
          nativeLocale.russian
            ? failed > 0 ? `Не удалось добавить ссылок: ${failed}` : `Узлов со ссылками: ${rows.length}`
            : failed > 0 ? `${failed} link(s) refused` : `Links on ${rows.length} node(s)`)
        postToUi({ type: 'DEV_LINKS_SET', failed, nodes: rows })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'DEV_LINK_SET', message: String((error as Error)?.message || error) })
      }
      break
    }

    case 'ANNOTATE': {
      // @agent write: the note Dev Mode shows on a layer — what the designer wants said about it, and which of its properties to pin beside the note
      // @agent param nodes: ids to annotate; omitted, the current selection
      // @agent param label: the note itself, markdown. Without properties this is the whole annotation
      // @agent param properties: names of the node's own properties to pin beside the note — width, fills, cornerRadius, fontSize, padding, layoutMode… A refusal lists all 33
      // @agent param category: the category by name or id, as the file defines them; the refusal names the ones there are
      // @agent param clear: true takes every annotation off instead of adding one
      try {
        const targets = await nodesFrom(msg.nodes)
        if (targets.length === 0) {
          refuse('ANNOTATE', 'name some nodes, or select something')
          break
        }

        const clearing = msg.clear === true
        let annotation: Annotation | null = null
        if (!clearing) {
          const label = typeof msg.label === 'string' ? msg.label : ''
          const asked = msg.properties === undefined ? [] : Array.isArray(msg.properties) ? msg.properties : [msg.properties]
          const wrong = asked.filter((one) => typeof one !== 'string' || !ANNOTATION_PROPERTIES.includes(one))
          if (wrong.length > 0) {
            refuse('ANNOTATE', `unknown propert(y/ies) ${wrong.map((one) => JSON.stringify(one)).join(', ')} — accepted: ${ANNOTATION_PROPERTIES.join(', ')}`)
            break
          }
          if (label.trim() === '' && asked.length === 0) {
            refuse('ANNOTATE', 'give a label, some properties, or clear: true')
            break
          }

          let categoryId: string | undefined
          if (typeof msg.category === 'string' && msg.category.trim() !== '') {
            const categories = await figma.annotations.getAnnotationCategoriesAsync()
            const wanted = msg.category.trim()
            const found =
              categories.find((one) => one.id === wanted) ??
              categories.find((one) => one.label.toLowerCase() === wanted.toLowerCase())
            if (!found) {
              refuse('ANNOTATE', `no category "${wanted}" — this file has: ${categories.map((one) => one.label).join(', ') || '(none)'}`)
              break
            }
            categoryId = found.id
          }

          annotation = {
            ...(label.trim() === '' ? {} : { labelMarkdown: label }),
            ...(asked.length > 0 ? { properties: (asked as string[]).map((type) => ({ type: type as AnnotationPropertyType })) } : {}),
            ...(categoryId ? { categoryId } : {}),
          }
        }

        const rows = []
        for (const node of targets) {
          const bag = node as unknown as { annotations?: ReadonlyArray<Annotation> }
          if (!('annotations' in bag)) {
            rows.push({ node: node.id, name: node.name, ok: false, error: `a ${node.type} cannot hold annotations` })
            continue
          }
          try {
            bag.annotations = clearing ? [] : [...(bag.annotations ?? []), annotation as Annotation]
            // Read back: an annotation Figma stored differently from the one asked for is the
            // answer, and the caller sees it here rather than in the next query.
            rows.push({
              node: node.id,
              name: node.name,
              ok: true,
              annotations: await describeAnnotations(bag.annotations ?? []),
            })
          } catch (error) {
            rows.push({ node: node.id, name: node.name, ok: false, error: String((error as Error)?.message || error) })
          }
        }
        figma.commitUndo()
        const failed = rows.filter((row) => row.ok === false).length
        figma.notify(
          nativeLocale.russian
            ? failed > 0 ? `Не удалось добавить заметку к узлам: ${failed}` : clearing ? `Удалено заметок: ${rows.length}` : `Добавлено заметок: ${rows.length}`
            : failed > 0 ? `${failed} node(s) refused the note` : clearing ? `Cleared ${rows.length}` : `Annotated ${rows.length}`)
        postToUi({ type: 'ANNOTATED', cleared: clearing, failed, nodes: rows })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'ANNOTATE', message: String((error as Error)?.message || error) })
      }
      break
    }

    case 'ANNOTATION_CATEGORIES': {
      // @agent read: the annotation categories this file defines — what ANNOTATE's category can name, with each one's colour and whether Figma shipped it
      const categories = await figma.annotations.getAnnotationCategoriesAsync()
      postToUi({ type: 'ANNOTATION_CATEGORIES', categories: categories.map(describeCategory), colours: ANNOTATION_COLOURS })
      break
    }
    case 'ANNOTATION_CATEGORY_SET': {
      // @agent write: add, rename, recolour or remove annotation categories — the vocabulary a team files its Dev Mode notes under
      // @agent param add: [{ label, color }] — color is one of yellow, orange, red, pink, violet, blue, teal, green
      // @agent param edit: [{ category, label?, color? }] — category by name or id
      // @agent param remove: [category] by name or id. Figma's presets cannot be removed
      try {
        const listOf = (value: unknown): unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : [value])
        const known = await figma.annotations.getAnnotationCategoriesAsync()
        const find = (wanted: unknown) => {
          const key = typeof wanted === 'string' ? wanted.trim() : ''
          const hit = known.find((one) => one.id === key) ?? known.find((one) => one.label.toLowerCase() === key.toLowerCase())
          if (!hit) throw new Error(`no category ${JSON.stringify(wanted)} — this file has: ${known.map((one) => one.label).join(', ') || '(none)'}`)
          return hit
        }
        const colour = (value: unknown): AnnotationCategoryColor => {
          if (typeof value !== 'string' || !ANNOTATION_COLOURS.includes(value)) {
            throw new Error(`color must be one of: ${ANNOTATION_COLOURS.join(', ')}`)
          }
          return value as AnnotationCategoryColor
        }
        const rows: Array<Record<string, unknown>> = []
        for (const entry of listOf(msg.add)) {
          const one = entry as { label?: unknown; color?: unknown }
          try {
            if (typeof one?.label !== 'string' || one.label.trim() === '') throw new Error('label must be a non-empty string')
            if (known.some((existing) => existing.label.toLowerCase() === (one.label as string).trim().toLowerCase())) {
              throw new Error(`a category "${one.label}" already exists — edit it instead`)
            }
            const made = await figma.annotations.addAnnotationCategoryAsync({ label: one.label.trim(), color: colour(one.color ?? 'blue') })
            rows.push({ action: 'add', ok: true, category: describeCategory(made) })
          } catch (error) {
            rows.push({ action: 'add', ok: false, label: one?.label, error: String((error as Error)?.message || error) })
          }
        }
        for (const entry of listOf(msg.edit)) {
          const one = entry as { category?: unknown; label?: unknown; color?: unknown }
          try {
            const category = find(one?.category)
            const before = describeCategory(category)
            if (one.label !== undefined) {
              if (typeof one.label !== 'string' || one.label.trim() === '') throw new Error('label must be a non-empty string')
              category.setLabel(one.label.trim())
            }
            if (one.color !== undefined) category.setColor(colour(one.color))
            const fresh = await figma.annotations.getAnnotationCategoryByIdAsync(category.id)
            rows.push({ action: 'edit', ok: true, before, after: fresh ? describeCategory(fresh) : null })
          } catch (error) {
            rows.push({ action: 'edit', ok: false, category: one?.category, error: String((error as Error)?.message || error) })
          }
        }
        for (const wanted of listOf(msg.remove)) {
          try {
            const category = find(wanted)
            if (category.isPreset) throw new Error(`"${category.label}" is one of Figma's presets and cannot be removed`)
            const before = describeCategory(category)
            category.remove()
            rows.push({ action: 'remove', ok: true, before })
          } catch (error) {
            rows.push({ action: 'remove', ok: false, category: wanted, error: String((error as Error)?.message || error) })
          }
        }
        if (rows.length === 0) {
          refuse('ANNOTATION_CATEGORY_SET', 'give add, edit or remove')
          break
        }
        figma.commitUndo()
        const after = await figma.annotations.getAnnotationCategoriesAsync()
        postToUi({ type: 'ANNOTATION_CATEGORIES', results: rows, categories: after.map(describeCategory), colours: ANNOTATION_COLOURS })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'ANNOTATION_CATEGORY_SET', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'MEASURE_LIST': {
      // @agent read: the measurement lines on this page — the distances a designer drew for the person building it
      // @agent param nodes: only the measurements touching these nodes; omitted, every one on the page
      try {
        const page = figma.currentPage
        const targets = msg.nodes === undefined ? [] : await nodesFrom(msg.nodes)
        const found =
          targets.length > 0
            ? targets.flatMap((node) => page.getMeasurementsForNode(node))
            : page.getMeasurements()
        // The same line touches two nodes, so asking about both returns it twice.
        const seen = new Set<string>()
        const rows = found.filter((one) => !seen.has(one.id) && seen.add(one.id)).map(describeMeasurement)
        postToUi({ type: 'MEASUREMENTS', page: { id: page.id, name: page.name }, total: rows.length, measurements: rows })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'MEASURE_LIST', message: String((error as Error)?.message || error) })
      }
      break
    }

    case 'MEASURE_SET': {
      // @agent write: draw, retitle or erase a measurement line between two nodes
      // @agent param add: [{ from: { node, side }, to: { node, side }, text?, offset? }] — side is TOP|RIGHT|BOTTOM|LEFT; offset is { inner: 0..1 } to sit along the span, or { outer: <pixels> } to stand off it
      // @agent param edit: [{ id, text?, offset? }] — the id MEASURE_LIST gives
      // @agent param remove: ["<id>"]
      try {
        const page = figma.currentPage
        const plan = planMeasurements(msg)
        if (plan.problems.length > 0) {
          refuse('MEASURE_SET', plan.problems.join(' · '))
          break
        }

        const done: Array<Record<string, unknown>> = []
        for (const one of plan.add) {
          try {
            const from = await figma.getNodeByIdAsync(one.from.node)
            const to = await figma.getNodeByIdAsync(one.to.node)
            if (!from || !to || !('type' in from) || !('type' in to)) {
              throw new Error(`no such node: ${!from ? one.from.node : one.to.node}`)
            }
            const made = page.addMeasurement(
              { node: from as SceneNode, side: one.from.side },
              { node: to as SceneNode, side: one.to.side },
              { ...(one.offset ? { offset: one.offset } : {}), ...(one.text !== undefined ? { freeText: one.text } : {}) }
            )
            done.push({ added: describeMeasurement(made) })
          } catch (error) {
            done.push({ added: `${one.from.node} → ${one.to.node}`, ok: false, error: String((error as Error)?.message || error) })
          }
        }
        for (const one of plan.edit) {
          try {
            const changed = page.editMeasurement(one.id, {
              ...(one.offset ? { offset: one.offset } : {}),
              ...(one.text !== undefined ? { freeText: one.text } : {}),
            })
            done.push({ edited: describeMeasurement(changed) })
          } catch (error) {
            done.push({ edited: one.id, ok: false, error: String((error as Error)?.message || error) })
          }
        }
        for (const id of plan.remove) {
          try {
            page.deleteMeasurement(id)
            done.push({ removed: id })
          } catch (error) {
            done.push({ removed: id, ok: false, error: String((error as Error)?.message || error) })
          }
        }
        figma.commitUndo()
        const failed = done.filter((entry) => (entry as { ok?: boolean }).ok === false).length
        figma.notify(
          nativeLocale.russian
            ? failed > 0 ? `Не удалось добавить измерений: ${failed}` : `Измерений: ${done.length}`
            : failed > 0 ? `${failed} measurement(s) refused` : `${done.length} measurement(s)`)
        postToUi({ type: 'MEASUREMENTS_SET', failed, done, total: page.getMeasurements().length })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'MEASURE_SET', message: String((error as Error)?.message || error) })
      }
      break
    }

    case 'NODE_ROUNDTRIP': {
      // @agent read: does a reading survive being sent back? Reads a node, builds a copy out of nothing but the reading, compares the two and removes the copy
      // @agent param nodes: the ids to check
      // @agent param depth: how many levels of children to carry across — 0 is the node alone, 3 by default
      // @agent param keep: true leaves the copy on the canvas beside the original, to look at
      // @agent param ignore: property names to leave out of the comparison, for the ones a file legitimately changes
      // @agent cost: one copy made and removed per node — the document is left as it was unless you keep it
      try {
        const ids = (Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]).map((id) => String(id))
        const depth = Math.min(Math.max(msg.depth ?? 3, 0), 12)
        const ignore = new Set((Array.isArray(msg.ignore) ? msg.ignore : []).map((one) => String(one)))

        const reports = []
        for (const id of ids) {
          const node = await figma.getNodeByIdAsync(id)
          if (!node || !('type' in node) || node.type === 'PAGE' || node.type === 'DOCUMENT') {
            reports.push({ node: id, ok: false, error: 'no such scene node' })
            continue
          }

          const original = node as SceneNode
          const dropped: RoundTripFinding[] = []
          const notValues: string[] = []

          const { spec } = await readSpecTree(original, depth, dropped, notValues, async (one) => {
            const main = await one.getMainComponentAsync().catch(() => null)
            return main ? { of: main.id } : null
          })
          if (!spec) {
            reports.push({ node: id, name: original.name, ok: false, error: `a ${original.type} cannot be recreated`, dropped })
            continue
          }

          const problems: string[] = []
          const plan = planCreate(spec, 'copy', problems)
          if (!plan || problems.length > 0) {
            reports.push({ node: id, name: original.name, ok: false, error: problems.join(' · ') || 'the reading did not plan', dropped })
            continue
          }

          // Beside the original, in the same parent: FILL, absolute positioning and hugging all
          // mean something different in a different parent, and a copy built on the page would
          // fail them for a reason that has nothing to do with the reading.
          const parent = (original.parent ?? figma.currentPage) as BaseNode & ChildrenMixin
          const copy = await createNode(plan, parent, false)
          const made = await figma.getNodeByIdAsync(copy.id)
          if (!made || !('type' in made)) {
            reports.push({ node: id, name: original.name, ok: false, error: 'the copy was not made', dropped })
            continue
          }

          const before = ((await describeNode(original, true)).props ?? {}) as Record<string, unknown>
          const after = ((await describeNode(made as SceneNode, true)).props ?? {}) as Record<string, unknown>
          const { same, diverged } = compare(before, after, ignore)
          const failed = copy.failures ?? []

          if (msg.keep !== true) {
            ;(made as SceneNode).remove()
            // A slide removed by a plugin lingers in Figma's slide grid; the grid is re-stated.
            if ((made as SceneNode).type === 'SLIDE') syncSlideGrid()
          } else figma.commitUndo()

          reports.push({
            node: id,
            name: original.name,
            type: original.type,
            ok: diverged.length === 0 && dropped.length === 0 && failed.length === 0,
            same: same.length,
            ...(diverged.length > 0 ? { diverged } : {}),
            ...(dropped.length > 0 ? { dropped } : {}),
            ...(failed.length > 0 ? { failed } : {}),
            ...(notValues.length > 0 ? { notValues } : {}),
            ...(msg.keep === true ? { copy: copy.id } : {}),
          })
        }

        const broken = reports.filter((one) => one.ok === false).length
        figma.notify(
          nativeLocale.russian
            ? broken > 0 ? `Не прошли проверку: ${broken} из ${reports.length}` : `Прошли проверку после записи и чтения: ${reports.length}`
            : broken > 0 ? `${broken} of ${reports.length} did not survive` : `${reports.length} survived the round trip`)
        postToUi({ type: 'ROUNDTRIP', checked: reports.length, broken, nodes: reports })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_ROUNDTRIP', message: String((error as Error)?.message || error) })
      }
      break
    }

    case 'NODE_SPEC': {
      // @agent read: a node as a portable spec — the reading another file can build from: library components by key, pictures as bytes, and what could not travel
      // @agent param nodes: the ids to read
      // @agent param depth: how many levels of children to carry — 0 is the node alone, 6 by default
      // @agent param budgetBytes: how many bytes of pictures to carry in one answer — 2 MB by default; past it a picture is named, not sent
      // @agent param localComponents: "frame" (default) brings an instance of a component that lives in this file across as the frame it shows; "key" sends the component's key, for a file that uses this one as a library
      // @agent cost: reads the subtree and the bytes of every picture in it
      try {
        specTrace = { command: 'NODE_SPEC', startedAt: Date.now() }
        const ids = (Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]).map((id) => String(id))
        const depth = Math.min(Math.max(msg.depth ?? 6, 0), 12)
        const budget = Math.min(Math.max(msg.budgetBytes ?? 2_000_000, 0), 2_500_000)
        const out = []
        const hashes = new Set<string>()
        for (const id of ids) {
          const node = await figma.getNodeByIdAsync(id)
          if (!node || !('type' in node) || node.type === 'PAGE' || node.type === 'DOCUMENT') {
            out.push({ source: id, ok: false, error: 'no such scene node' })
            continue
          }
          const original = node as SceneNode
          const dropped: RoundTripFinding[] = []
          const notValues: string[] = []
          const detached: string[] = []
          // Another file can only make an instance from a component it can import: a library
          // one, by key. A main that lives only in this file — or nowhere — comes across as the
          // frame it shows, and says so.
          // Never `getPublishStatusAsync` here: it goes out to the team library, and when that call
          // hangs it wedges every library read in the session — live, it took the plugin with it
          // until the designer reopened it. A main from a library travels by key; a main local to
          // this file comes across as the frame it shows unless the caller vouches that the other
          // file has this one as a library (`localComponents: "key"`).
          const { spec } = await readSpecTree(original, depth, dropped, notValues, async (one) => {
            traceSpec('finding the main component', `${one.name} (${one.id})`)
            let main: ComponentNode | null
            try {
              main = await withCeiling(one.getMainComponentAsync(), 20_000, `the main component of ${one.name}`)
            } catch (error) {
              return { detach: true, why: String((error as Error)?.message || error) }
            }
            if (!main) return { detach: true, why: 'its main component is gone' }
            if (main.remote || msg.localComponents === 'key') return { of: main.key }
            return { detach: true, why: `its main "${main.name}" lives in this file — pass localComponents: "key" if the other file uses this one as a library` }
          }, detached)
          if (!spec) {
            out.push({ source: id, name: original.name, ok: false, error: `a ${original.type} cannot be recreated`, dropped })
            continue
          }
          for (const hash of imageHashesIn(spec)) hashes.add(hash)
          out.push({
            source: id,
            name: original.name,
            type: original.type,
            ok: true,
            spec,
            before: ((await describeNode(original, true)).props ?? {}) as Record<string, unknown>,
            ...(dropped.length > 0 ? { dropped } : {}),
            ...(notValues.length > 0 ? { notValues } : {}),
            ...(detached.length > 0 ? { detached } : {}),
          })
        }
        // Pictures by hash, once each however many layers paint them. The answer has a ceiling
        // — the sandbox-to-UI hop stalls past about 3 MB — so past the budget a picture is named
        // rather than sent, and the building side reports it as not carried.
        const images: Record<string, string> = {}
        const skipped: Array<{ hash: string; why: string }> = []
        let spent = 0
        for (const hash of hashes) {
          traceSpec('reading picture bytes', hash)
          const image = figma.getImageByHash(hash)
          let bytes: Uint8Array | null = null
          let why = 'the picture could not be read'
          try {
            bytes = image ? await withCeiling(image.getBytesAsync(), 30_000, 'the picture bytes') : null
          } catch (error) {
            why = String((error as Error)?.message || error)
          }
          if (!bytes) {
            skipped.push({ hash, why })
            continue
          }
          if (spent + bytes.length > budget) {
            skipped.push({ hash, why: `over the ${Math.round(budget / 1000)} kB budget for one call (${Math.round(bytes.length / 1000)} kB)` })
            continue
          }
          images[hash] = figma.base64Encode(bytes)
          spent += bytes.length
        }
        const took = Date.now() - (specTrace?.startedAt ?? Date.now())
        specTrace = null
        postToUi({ type: 'NODE_SPECS', ms: took, nodes: out, images, ...(skipped.length > 0 ? { imagesSkipped: skipped } : {}) })
      } catch (error) {
        specTrace = null
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_SPEC', message: String((error as Error)?.message || error) })
      }
      break
    }
    case 'TRANSFER_STATUS': {
      // @agent read: where a portable read (NODE_SPEC) is right now — the layer and the step it is waiting on, and for how long; idle when none is running
      postToUi({
        type: 'TRANSFER_STATUS',
        ...(specTrace
          ? { running: specTrace.command, step: specTrace.step ?? 'starting', node: specTrace.node ?? null, elapsedMs: Date.now() - specTrace.startedAt, stepMs: specTrace.at ? Date.now() - specTrace.at : null }
          : { running: null }),
      })
      break
    }
    case 'NODE_BUILD': {
      // @agent write: build nodes from portable specs (NODE_SPEC's answer, usually from another file), read them back and say what did not survive
      // @agent param nodes: an array of { source, spec, before } — NODE_SPEC's nodes, as they came
      // @agent param images: NODE_SPEC's images — the bytes of each picture, by the hash it had where it came from
      // @agent param parent: where the copies go — a frame, section or page id; the current page when omitted
      // @agent param ignore: property names to leave out of the comparison, for the ones a file legitimately changes
      // @agent param dryRun: true checks every spec plans and changes nothing
      // @agent cost: one subtree made per node; one call is one undo step
      try {
        const rows = (Array.isArray(msg.nodes) ? msg.nodes : [msg.nodes]) as Array<{ source?: unknown; spec?: unknown; before?: unknown }>
        /** Key → null when it imported, or why it did not — asked once per call, not once per copy. */
        const componentImports = new Map<string, string | null>()
        const images = (msg.images && typeof msg.images === 'object' ? msg.images : {}) as Record<string, string>
        const ignore = new Set((Array.isArray(msg.ignore) ? msg.ignore : []).map((one) => String(one)))
        const dry = msg.dryRun === true
        let parent: BaseNode & ChildrenMixin = figma.currentPage
        if (typeof msg.parent === 'string' && msg.parent !== '') {
          const found = await figma.getNodeByIdAsync(msg.parent)
          if (!found || !('appendChild' in found)) {
            refuse('NODE_BUILD', `${msg.parent} is not a frame, section or page that can hold layers`)
            break
          }
          if (found.type === 'PAGE') await (found as PageNode).loadAsync()
          parent = found as BaseNode & ChildrenMixin
        }
        const reports = []
        for (const row of rows) {
          const source = String(row?.source ?? '?')
          if (!row || typeof row.spec !== 'object' || row.spec === null) {
            reports.push({ source, ok: false, error: 'no spec to build' })
            continue
          }
          // A picture travels as bytes and gets a new hash here; one already in this file keeps
          // its own. What did not travel is named rather than painted grey.
          const missing: string[] = []
          let spec = withImages(row.spec as CreateSpec, (hash) => (figma.getImageByHash(hash) ? { hash } : images[hash] ? { bytes: images[hash] } : (missing.push(hash), null)))
          // A component this file cannot import — a library it does not have enabled — would
          // fail the whole subtree from deep inside it. Each key is tried once, with a ceiling, and
          // an instance of one that is not here is taken out and named rather than sinking the rest.
          const unavailable: Array<{ name: string; key: string; why: string }> = []
          for (const key of instanceKeysIn(spec)) {
            if (componentImports.has(key)) continue
            try {
              await withCeiling(figma.importComponentByKeyAsync(key), 20_000, `importing component ${key.slice(0, 8)}…`)
              componentImports.set(key, null)
            } catch (error) {
              componentImports.set(key, String((error as Error)?.message || error))
            }
          }
          spec = withoutInstances(spec, (key) => componentImports.get(key) ?? null, unavailable)
          const problems: string[] = []
          const plan = planCreate(spec, 'spec', problems)
          if (!plan || problems.length > 0) {
            reports.push({ source, ok: false, error: problems.slice(0, 6).join(' · ') || 'the spec did not plan' })
            continue
          }
          if (dry) {
            reports.push({ source, ok: true, dryRun: true, ...(missing.length > 0 ? { imagesMissing: missing } : {}), ...(unavailable.length > 0 ? { unavailable } : {}) })
            continue
          }
          let made: Awaited<ReturnType<typeof createNode>>
          try {
            made = await createNode(plan, parent, false)
          } catch (error) {
            reports.push({ source, ok: false, error: String((error as Error)?.message || error), ...(unavailable.length > 0 ? { unavailable } : {}) })
            continue
          }
          const copy = await figma.getNodeByIdAsync(made.id)
          if (!copy || !('type' in copy)) {
            reports.push({ source, ok: false, error: 'the copy was not made' })
            continue
          }
          const before = imagesBlind((row.before ?? {}) as Record<string, unknown>)
          const after = imagesBlind(((await describeNode(copy as SceneNode, true)).props ?? {}) as Record<string, unknown>)
          const { same, diverged } = compare(before, after, ignore)
          const failed = made.failures ?? []
          reports.push({
            source,
            node: copy.id,
            name: (copy as SceneNode).name,
            ok: diverged.length === 0 && failed.length === 0 && missing.length === 0 && unavailable.length === 0,
            same: same.length,
            ...(diverged.length > 0 ? { diverged } : {}),
            ...(failed.length > 0 ? { failed } : {}),
            ...(missing.length > 0 ? { imagesMissing: missing } : {}),
            ...(unavailable.length > 0 ? { unavailable } : {}),
          })
        }
        if (!dry && reports.some((one) => 'node' in one)) figma.commitUndo()
        postToUi({ type: 'NODE_BUILT', dryRun: dry, parent: { id: parent.id, name: (parent as BaseNode).name }, nodes: reports })
      } catch (error) {
        postToUi({ type: 'CANVAS_ERROR', command: 'NODE_BUILD', message: String((error as Error)?.message || error) })
      }
      break
    }

    /* ---- user modules ---- */
    case 'MODULES_LIST': {
      // @agent read: the installed user modules, what each may run, and why any of them is unusable
      postToUi({ type: 'MODULES', modules: describeModules(userModules), limitBytes: MODULE_SIZE_LIMIT })
      break
    }
    case 'MODULE_SCHEMA': {
      // @agent read: the canonical user-module JSON Schema, starter file, runtime rules and limits
      postToUi({
        type: 'MODULE_SCHEMA',
        schemaId: MODULE_SCHEMA_ID,
        schema: MODULE_JSON_SCHEMA,
        template: MODULE_TEMPLATE,
        guide: MODULE_AUTHORING_GUIDE,
        schemaJson: JSON.stringify(MODULE_JSON_SCHEMA, null, 2),
        templateJson: JSON.stringify(MODULE_TEMPLATE, null, 2),
        agentPrompt: moduleAgentPrompt(),
      })
      break
    }
    case 'MODULE_INSPECT': {
      // @agent read: what a module file would be and what it would be allowed to run — installs nothing
      // @agent param file: the module document, object or JSON text; nothing is stored either way
      const { module: parsed, problems } = parseUserModule(msg.file, UI_COMMANDS)
      if (!parsed) {
        postToUi({ type: 'MODULE_REJECTED', problems })
        break
      }
      const stored = await readStoredModules()
      const installedVersion = versionOf(stored[parsed.id])
      postToUi({
        type: 'MODULE_INSPECTED',
        id: parsed.id,
        name: parsed.name,
        summary: parsed.summary,
        version: parsed.version,
        ...(parsed.author ? { author: parsed.author } : {}),
        screens: Object.keys(parsed.screens),
        commands: parsed.commands.map((command) => ({
          name: command.name,
          access: command.access,
          summary: command.summary,
          confirms: command.confirms,
        })),
        // Derived from the steps, so consent is given against what the module can actually do
        // rather than against what it says about itself.
        capabilities: moduleCapabilities(parsed, UI_COMMANDS),
        installed: parsed.id in stored,
        ...(installedVersion ? { installedVersion } : {}),
        downgrade: installedVersion ? compareModuleVersions(parsed.version, installedVersion) < 0 : false,
      })
      break
    }
    case 'MODULE_INSTALL': {
      // @agent write: validate a module file and install it — refused whole if anything in it does not check out
      // @agent param file: the complete declarative module object
      // @agent param replace: true overwrites a module already installed under the same id
      // @agent param allowDowngrade: true explicitly permits replacing a newer SemVer
      try {
        const result = await installUserModule(msg.file, {
          replace: msg.replace === true,
          allowDowngrade: msg.allowDowngrade === true,
        })
        figma.notify(
          nativeLocale.russian
            ? `${result.replaced ? 'Обновлён' : 'Установлен'} модуль «${result.module.name}»`
            : `${result.replaced ? 'Updated' : 'Installed'} "${result.module.name}"`)
        postToUi({
          type: 'MODULE_INSTALLED',
          id: result.module.id,
          replaced: result.replaced,
          capabilities: moduleCapabilities(result.module, UI_COMMANDS),
          modules: describeModules(userModules),
        })
      } catch (error) {
        if (error instanceof ModuleValidationError) {
          figma.notify(
            nativeLocale.russian
              ? `Модуль отклонён · проблем: ${error.problems.length}`
              : `Module refused: ${error.problems.length} problem(s)`, { error: true })
          postToUi({ type: 'MODULE_REJECTED', problems: error.problems })
        } else {
          const message = String((error as Error)?.message || error)
          figma.notify((nativeLocale.russian ? 'Не удалось установить модуль: ' : 'Install failed: ') + message, { error: true })
          postToUi({ type: 'MODULE_ERROR', message })
        }
      }
      break
    }
    case 'MODULE_REMOVE': {
      // @agent write: uninstall a module, and forget what it stored
      // @agent param id: the module to uninstall, as MODULES_LIST names it
      try {
        await removeUserModule(msg.id)
        figma.notify(
          nativeLocale.russian
            ? `Удалён модуль «${msg.id}»`
            : `Removed "${msg.id}"`)
        postToUi({ type: 'MODULE_REMOVED', id: msg.id, modules: describeModules(userModules) })
      } catch (error) {
        refuse('MODULE_REMOVE', String((error as Error)?.message || error))
      }
      break
    }
    case 'MODULE_ENABLE': {
      // @agent write: switch a module on or off without uninstalling it
      // @agent param id: the module, as MODULES_LIST names it
      // @agent param enabled: true to switch it on, false to leave it installed and inert
      try {
        await setUserModuleEnabled(msg.id, msg.enabled)
        postToUi({ type: 'MODULES', modules: describeModules(userModules), limitBytes: MODULE_SIZE_LIMIT })
      } catch (error) {
        refuse('MODULE_ENABLE', String((error as Error)?.message || error))
      }
      break
    }
    case 'MODULE_VIEW': {
      // @agent read: a module's screens as declared, with the values its fields currently hold
      // @agent param id: the module, as MODULES_LIST names it
      // @agent param screen: "main" or "settings"
      const entry = userModules.find((candidate) => candidate.id === msg.id)
      if (!entry?.module) {
        refuse('MODULE_VIEW', `no usable module "${msg.id}" — MODULES_LIST says why`)
        break
      }
      // Both screens in one answer. A module's `settings` screen belongs in the panel's own
      // Settings sub-page — the same place every other target keeps its options — so the panel
      // needs both at once, and fetching them separately only invented an ordering problem.
      postToUi({
        type: 'MODULE_SCREEN',
        id: entry.id,
        name: entry.module.name,
        summary: entry.module.summary,
        screens: {
          main: entry.module.screens.main.blocks,
          ...(entry.module.screens.settings ? { settings: entry.module.screens.settings.blocks } : {}),
        },
        fields: entry.module.state,
        // Secrets are write-only outside the sandbox: the password field renders empty and
        // MODULE_VIEW cannot be used through plugin.call to recover one.
        state: redactedModuleState(entry),
        secretsSet: moduleSecretsSet(entry),
      })
      break
    }
    case 'MODULE_STATE_SET': {
      // @agent write: set one field of a module's own state, checked against the type it declared
      // @agent param id: the module, as MODULES_LIST names it
      // @agent param field: the state field it declared
      // @agent param value: the new value, checked against the declared type and numeric bounds
      try {
        const result = await configureUserModule(msg.id, undefined, { [msg.field]: msg.value })
        const updated = userModules.find((candidate) => candidate.id === msg.id)
        postToUi({ type: 'MODULE_STATE', id: msg.id, state: result.state, secretsSet: updated ? moduleSecretsSet(updated) : [] })
      } catch (error) {
        refuse('MODULE_STATE_SET', String((error as Error)?.message || error))
      }
      break
    }
    case 'MODULE_RUN': {
      // @agent write: run one button of a module's screen — write-gated because the button may be
      // @agent param block: the index of the button in that screen's blocks, as MODULE_VIEW numbers them
      // @agent param id: the module, as MODULES_LIST names it
      // @agent param screen: "main" or "settings" — which screen the button is on
      // @agent param confirm: true gets past a `confirm` step the module put in the way; without it the run stops there and says so
      const entry = userModules.find((candidate) => candidate.id === msg.id)
      const screen = entry?.module?.screens[msg.screen]
      const block = screen?.blocks[msg.block]
      if (!entry?.module || !block) {
        refuse('MODULE_RUN', `no block ${msg.block} on the ${msg.screen} screen of "${msg.id}"`)
        break
      }
      if (block.block !== 'button') {
        refuse('MODULE_RUN', `block ${msg.block} is a ${block.block}, not a button`)
        break
      }
      const currentState = moduleStateOf(entry)
      if (!conditionMatches(block.when, currentState) || (block.disabledWhen && conditionMatches(block.disabledWhen, currentState))) {
        refuse('MODULE_RUN', `button "${block.label}" is not currently available`)
        break
      }
      try {
        // The steps are read from what is stored, never taken from the caller: the panel names
        // which button was pressed, and the sandbox decides what that means.
        const report = await runModuleCommand(
          entry.module,
          { name: `${entry.id}#${msg.screen}[${msg.block}]`, summary: block.label, params: [], steps: block.steps, access: 'write', confirms: block.steps.some((step) => 'confirm' in step) },
          {},
          {
            call: (message) => handleUiMessage(message as PluginMessage),
            record: async (work) => {
              const sink = beginRecording()
              try {
                await work()
              } finally {
                endRecording(sink)
              }
              return sink
            },
            confirmed: msg.confirm === true,
            state: currentState,
          }
        )
        if (report.ok) {
          const stored = await readStoredModules()
          const held = stored[msg.id]
          if (held) await writeStoredModules({ ...stored, [msg.id]: { ...held, state: report.state } })
        }
        postToUi({
          type: 'MODULE_RUN_REPORT',
          id: msg.id,
          screen: msg.screen,
          block: msg.block,
          report: { ...report, state: redactModuleState(entry.module, report.state) },
        })
        if (report.error) figma.notify(`${block.label}: ${report.error}`, { error: true })
      } catch (error) {
        const message = String((error as Error)?.message || error)
        figma.notify(
          nativeLocale.russian
            ? `${block.label} — ошибка: ${message}`
            : `${block.label} failed: ${message}`, { error: true })
        postToUi({ type: 'MODULE_ERROR', message })
      }
      break
    }
    case 'MODULE_EXPORT': {
      // @agent read: hand back a module's file exactly as it was installed, to save or pass on
      // @agent param id: the module to hand back as its manifest
      const registered = userModules.find((candidate) => candidate.id === msg.id)
      if (!registered) {
        refuse('MODULE_EXPORT', `no module "${msg.id}" is installed`)
        break
      }
      postToUi({
        type: 'MODULE_FILE',
        id: msg.id,
        // The object is for the panel, which receives this message whole and builds a download
        // from it. The text is for everyone else: a module is deeply nested by nature — steps
        // inside buttons inside screens — and the agent channel digests a reply structurally,
        // so an object handed over that way arrives with its steps summarised into
        // "nested too deep to quote" and cannot be installed anywhere. A long string does not
        // get summarised, it gets written to disk verbatim. Observed, not guessed: the first
        // export read back through the bridge would not re-validate.
        file: registered.stored.file,
        json: JSON.stringify(registered.stored.file, null, 1),
        state: redactedModuleState(registered),
      })
      break
    }

    case 'GENERATE_KIT': {
      // @agent write: draw the starter component kit onto the canvas
      try {
        requireEditor('components.create', 'GENERATE_KIT')
        const snapshot = await readAllVariables()
        const colorVariables = snapshot.variables
          .filter((variable) => variable.resolvedType === 'COLOR')
          .map((variable) => ({ id: variable.id, name: variable.name }))
        const report = await generateDesignKit(colorVariables)
        postToUi({ type: 'KIT_GENERATED', report })
        figma.notify(
          nativeLocale.russian
            ? `Набор: компонентов — ${report.components}, вариантов — ${report.variants}` +
              (report.slots > 0 ? `, слотов — ${report.slots}` : '') +
              (report.bound > 0 ? ` · привязано к токенам: ${report.bound}` : ' · подходящих токенов нет, использованы значения по умолчанию')
            : `Kit: ${report.components} components, ${report.variants} variants` +
            (report.slots > 0 ? `, ${report.slots} slots` : '') +
            (report.bound > 0 ? ` — ${report.bound} bound to tokens` : ' — no matching tokens, using defaults')
        )
      } catch (error) {
        postToUi({ type: 'KIT_ERROR', message: error instanceof Error ? error.message : String(error) })
      }
      break
    }
    case 'IMPORT_TRANSLATIONS': {
      // @agent write: write translated strings back into the text layers
      // @agent param content: the file itself, as text
      // @agent param format: "po" or "json"
      // @agent param scope: what is read — { mode: "page" }, { mode: "selection" }, or { mode: "frame", frameId } for one frame and everything under it
      try {
        const roots = await rootsForScope(msg.scope)
        const index = await indexSceneNodes(roots)
        const textNodes: TextNode[] = []
        for (const node of index.values()) if (node.type === 'TEXT') textNodes.push(node)
        const result = await importTranslations(msg.content, msg.format, textNodes)
        postToUi({
          type: 'IMPORT_TRANSLATIONS_RESULT',
          applied: result.applied.length,
          skipped: result.skipped.map((skip) => ({ reason: skip.reason, msgid: skip.entry.msgid })),
          overflows: result.overflows.map(({ nodeId, nodeName, expected, actual }) => ({ nodeId, nodeName, expected, actual })),
        })
        figma.notify(
          nativeLocale.russian
            ? `Переводы: применено — ${result.applied.length}, пропущено — ${result.skipped.length}` +
              (result.overflows.length > 0 ? `, не поместилось — ${result.overflows.length}` : '')
            : `Translations: ${result.applied.length} applied, ${result.skipped.length} skipped` +
            (result.overflows.length > 0 ? `, ${result.overflows.length} overflow(s)` : '')
        )
      } catch (error) {
        postToUi({
          type: 'IMPORT_TRANSLATIONS_ERROR',
          message: error instanceof Error ? error.message : String(error),
        })
      }
      break
    }
    case 'CONFIRM_EXPORT': {
      // @agent write: run the full export: builds every file, saves version history and relaunch data
      // @agent param scope: what is read — { mode: "page" }, { mode: "selection" }, or { mode: "frame", frameId } for one frame and everything under it
      // @agent param modules: which halves of the package are built — { tokens, templates, i18n, animation }
      // @agent param cssFile: the name the stylesheet is written and linked as, e.g. "tokens.css"
      // @agent param existingFiles: what the repository already holds, as { path: contents } — the plan compares against it rather than overwriting blindly
      const { scope, modules, cssFile } = msg
      const roots = await rootsForScope(scope)
      requireNonEmptyScope('CONFIRM_EXPORT', roots, scope)
      let stage = 'scan'
      try {
        postToUi({ type: 'EXPORT_PROGRESS', stage: 'scan', percent: 10 })
        const exportOptions = withFileDocs(await loadExportOptions())
        // The full snapshot is what tokens.css is made of, so it is read only when that module is
        // on; the emitters need names, and those come from the ids the scope binds (60-90s of
        // library import saved on every export that ships templates alone).
        const [irNodes, sceneNodesById, snapshot] = await Promise.all([
          Promise.all(roots.map((root) => serializeNode(root))),
          indexSceneNodes(roots),
          modules.tokens
            ? readAllVariables({ collectionMerges: exportOptions.themeMerges.groups })
            : readLocalVariables(),
        ])
        const nodes = irNodes.filter((node): node is IrNode => node !== null)
        const pageRoots = nodes.filter((node): node is IrContainerNode => node.type === 'container')
        const variableNamesById = modules.tokens
          ? new Map(snapshot.variables.map((variable) => [variable.id, variable.name]))
          : await variableNamesForScope(sceneNodesById.values())
        const motionExport = buildMotionExport(sceneNodesById, modules)
        if (modules.templates) await addReactionDestinationsToScene(pageRoots, sceneNodesById)
        // A hover/press variant lives in the component set, outside every exported page tree, so
        // the asset pass never saw its image fills and `getCSSAsync` could only offer the
        // `url(<path-to-image>)` placeholder for them. Serializing those destinations gives the
        // asset pass their fills (and this map their url()s), which is the difference between a
        // hover that swaps a photo and a hover that blanks the element.
        const stateNodes = modules.templates ? await serializeReactionDestinations(pageRoots, sceneNodesById) : []
        const stateImageUrlsByNodeId = new Map<string, readonly string[]>()
        for (const stateNode of stateNodes) {
          const collect = (node: IrNode): void => {
            const urls = imageFillUrls(node)
            if (urls.length > 0) stateImageUrlsByNodeId.set(node.id, urls)
            if ('children' in node) for (const child of node.children) collect(child)
          }
          collect(stateNode)
        }

        stage = 'i18n'
        postToUi({ type: 'EXPORT_PROGRESS', stage: 'i18n', percent: 30 })
        const entries = modules.i18n ? await extractAllStrings(roots) : []

        stage = 'templates'
        postToUi({ type: 'EXPORT_PROGRESS', stage: 'templates', percent: 55 })
        const assetSourcesById = sceneNodesById as unknown as ReadonlyMap<string, AssetSourceNode>
        if (modules.templates) await annotateVectorLeaves(nodes, assetSourcesById)
        const videoBytesById = modules.templates ? await annotateVideoFills(nodes, assetSourcesById) : undefined
        const manualAssets = modules.templates ? collectManualAssets(nodes) : []
        if (manualAssets.length > 0) {
          figma.notify(
            nativeLocale.russian
              ? `Видео: ${manualAssets.length}. Figma API не позволяет их экспортировать. Прикрепите их в панели плагина или скачайте в Dev Mode (Shift+D) → Assets → Download`
              : `${manualAssets.length} video(s): Figma API can't export them — attach in the plugin panel, or Dev Mode (Shift+D) → Assets → Download`,
            { timeout: 8000 }
          )
        }
        const themeSets =
          modules.templates &&
          exportOptions.targetOptions.framework === 'bootstrap' &&
          exportOptions.targetOptions.bootstrapFidelity === 'theme'
            ? await collectThemableSets(sceneNodesById)
            : undefined
        const breakpointTokens = extractBreakpointTokens(snapshot)
        // The locales the package is built for. Only a package that ships more than one catalog
        // gets `i18n_patterns` and the switcher — a single-language site with a language menu of
        // one entry is worse than none.
        const targetLanguages = modules.i18n
          ? parseLanguages(exportOptions.i18n.languages, exportOptions.i18n.sourceLanguage)
          : []
        let startPageId: string | undefined
        try {
          startPageId = figma.currentPage.flowStartingPoints[0]?.nodeId
        } catch { /* older API surface — the first exported frame takes the root URL instead */ }
        const [project, assets] = await Promise.all([
          modules.templates
            ? emitDjangoProject(pageRoots, sceneNodesById, variableNamesById, {
                cssFile,
                tokensCssFile: modules.tokens ? 'css/tokens.css' : null,
                animationLinks: motionExport.animationLinks,
                framework: frameworkLinksFrom(exportOptions, modules.tokens),
                themeSets,
                breakpointTokens,
                startPageId,
                languageSwitcher: targetLanguages.length > 0 && exportOptions.targetOptions.djangoScaffold,
                stateImageUrlsByNodeId,
              })
            : undefined,
          modules.templates
            ? collectExportAssets([...nodes, ...stateNodes], assetSourcesById, (hash) => figma.getImageByHash(hash), videoBytesById)
            : [],
        ])

        stage = 'assets'
        postToUi({ type: 'EXPORT_PROGRESS', stage: 'assets', percent: 80 })
        const po = modules.i18n && entries.length > 0 ? emitPo(entries, { sourceLanguage: exportOptions.i18n.sourceLanguage }) : undefined
        const localeCatalogs =
          modules.i18n && entries.length > 0 && targetLanguages.length > 0
            ? emitLocaleCatalogs(entries, targetLanguages, exportOptions.i18n.sourceLanguage)
            : undefined
        // The Django project that serves the templates. Only for the django platform: the Tauri
        // tree below re-roots templates/ and static/ into a webview app with no Python in it.
        const scaffold =
          project && exportOptions.targetOptions.djangoScaffold && exportOptions.targetOptions.platform === 'django'
            ? emitDjangoScaffold({
                pages: project.pageRoutes,
                projectName: 'config',
                appName: 'design',
                languages: [exportOptions.i18n.sourceLanguage, ...targetLanguages]
                  .filter((code, index, all) => all.indexOf(code) === index)
                  .map((code) => ({ code, label: languageLabel(code) })),
                defaultLanguage: exportOptions.i18n.sourceLanguage,
                staticCssFile: cssFile,
              })
            : undefined

        const files: Record<string, ExportFileContent> = project
          ? buildExportTree({
              project,
              tokensCss: '',
              cssFile,
              po,
              localeCatalogs,
              scaffold,
              assets,
              animation: motionExport.animation,
            })
          : {}
        if (!project) {
          for (const asset of assets) files[`static/img/${asset.filename}`] = asset.content
          if (po) files['locale/figma.po'] = po
        }
        delete files['static/css/tokens.css']
        // Kept in scope past the emit: DESIGN.md documents the variables that actually shipped
        // (and, for bootstrap, which `--bs-*` a token satisfied) — it must read the same artifacts.
        let tokenArtifacts: ReturnType<typeof emitTokenArtifacts> | undefined
        let bootstrapArtifacts: ReturnType<typeof emitBootstrapArtifacts> | undefined
        if (modules.tokens) {
          tokenArtifacts = emitTokenArtifacts(snapshot, tokenEmitOptionsFrom(exportOptions, readRenameMap()))
          files['static/css/tokens.css'] = tokenArtifacts.css
          if (exportOptions.tokens.emitJson) files['tokens.json'] = tokenArtifacts.json
          if (exportOptions.targetOptions.framework === 'bootstrap') {
            bootstrapArtifacts = emitBootstrapArtifacts(
              tokenArtifacts.source,
              { ordered: tokenArtifacts.themes, defaultTheme: tokenArtifacts.defaultTheme },
              { themeAttribute: tokenEmitOptionsFrom(exportOptions).themeAttribute }
            )
            if (bootstrapArtifacts.css) files['static/css/bootstrap-tokens.css'] = bootstrapArtifacts.css
            files['bootstrap.map.json'] = bootstrapArtifacts.mapJson
            if (exportOptions.tokens.emitScss && bootstrapArtifacts.scss) files['static/scss/_tokens.scss'] = bootstrapArtifacts.scss
          }
        }
        if (modules.animation) files['static/js/motion-tokens.js'] = emitMotionTokensJs(snapshot)
        if (!project && motionExport.animation.css) files['static/css/animations.css'] = motionExport.animation.css
        if (!project && motionExport.animation.js) files['static/js/animations.js'] = motionExport.animation.js

        // Tauri platform: the django emit above is the platform-neutral heavy lifting; here its
        // template subset renders to static HTML and the tree re-roots into the Tauri v2 vanilla
        // shape (src/ = frontendDist, src-tauri/ scaffold). Root docs (tokens.json, DESIGN.md
        // below, …) stay; the django-layout templates/ + static/ entries are replaced wholesale.
        let tauriPageHrefs: Record<string, string> | undefined
        if (exportOptions.targetOptions.platform === 'tauri' && project) {
          // `startPageId` is already resolved above (the django emit needs it to decide which page
          // serves at the site root); the Tauri window just reuses that same start frame.
          const startRootId =
            startPageId && pageRoots.some((root) => root.id === startPageId) ? startPageId : pageRoots[0]?.id
          const startScene = startRootId ? sceneNodesById.get(startRootId) : undefined
          const windowSize =
            startScene && 'width' in startScene
              ? { width: startScene.width, height: startScene.height }
              : { width: 1024, height: 768 }

          const bootstrapTokensCss = files['static/css/bootstrap-tokens.css']
          for (const key of Object.keys(files)) {
            if (key.startsWith('templates/') || key.startsWith('static/')) delete files[key]
          }
          const tauri = buildTauriExportTree({
            project,
            pageRoots,
            cssFile,
            tokensCss: modules.tokens && tokenArtifacts ? tokenArtifacts.css : null,
            animation: motionExport.animation,
            motionTokensJs: modules.animation ? emitMotionTokensJs(snapshot) : null,
            assets,
            productName: figma.root.name,
            startPageId,
            window: windowSize,
            bootstrapVersion:
              exportOptions.targetOptions.framework === 'bootstrap'
                ? exportOptions.targetOptions.bootstrapVersion
                : undefined,
            manualAssetNotes: manualAssets.map((asset) => asset.assetSrc),
          })
          Object.assign(files, tauri.files)
          tauriPageHrefs = tauri.pageHrefs
          if (typeof bootstrapTokensCss === 'string' && bootstrapTokensCss) {
            files['src/assets/css/bootstrap-tokens.css'] = bootstrapTokensCss
          }
        }

        const exportedAt = new Date().toISOString()

        // Component configuration (the designer's behaviour contract) for the components this
        // export actually shipped as partials. A description lives on the SET, so a variant child
        // resolves up to its parent — and duplicates collapse to one entry.
        let componentDocs: ComponentDoc[] = []
        if (exportOptions.docs.componentDocs && project) {
          const documentable = new Map<string, ComponentSetNode | ComponentNode>()
          for (const path of Object.keys(project.partials)) {
            const nodeId = project.fileNodeIds[path]
            const node = sceneNodesById.get(nodeId) ?? ((await figma.getNodeByIdAsync(nodeId).catch(() => null)) as SceneNode | null)
            if (!node) continue
            const owner =
              node.type === 'COMPONENT' && node.parent?.type === 'COMPONENT_SET'
                ? (node.parent as ComponentSetNode)
                : node.type === 'COMPONENT' || node.type === 'COMPONENT_SET'
                  ? (node as ComponentSetNode | ComponentNode)
                  : null
            if (owner && !documentable.has(owner.id)) documentable.set(owner.id, owner)
          }
          const collected = await collectComponentDocs(
            exportOptions.docs.componentPreviews,
            exportOptions.docs.previewBudgetMb,
            [...documentable.values()]
          )
          componentDocs = collected.docs
          for (const path of Object.keys(collected.files)) files[path] = collected.files[path]
          const componentsMd = buildComponentsMd(componentDocs, {
            fileName: figma.root.name,
            generatedAt: exportedAt,
            usage:
              exportOptions.targetOptions.platform === 'tauri'
                ? 'Each component below is rendered inline into the static `src/*.html` pages. ' +
                  'The markup is generated; the behaviour written here is NOT — implement it in your JS.'
                : 'Each component below ships as a `templates/components/…` partial. The markup is ' +
                  'generated; the behaviour written here is NOT — implement it in your view/JS.',
            // Resolve `Y300`/`glyph/tetriary` in the prose against the tokens this export shipped.
            tokens: tokenArtifacts
              ? buildTokenEntries(tokenArtifacts.emitted, tokenArtifacts.themes, tokenArtifacts.defaultTheme)
              : [],
          })
          if (componentsMd) files[COMPONENTS_FILE] = componentsMd
        }

        // DESIGN.md — the agent-facing contract for this package (docs the Django target ships).
        // Its guardrails come from a canvas audit; a lint failure must never sink the export, so
        // the section degrades to "audit unavailable" instead of throwing.
        let lintAudit: DjangoDesignMdInput['lint'] = null
        try {
          const findings = await lintScopeAsync(roots, { maxNestingDepth: exportOptions.lint.maxNestingDepth })
          const counts: Partial<Record<LintFinding['rule'], number>> = {}
          for (const finding of findings) counts[finding.rule] = (counts[finding.rule] ?? 0) + 1
          lintAudit = { counts, total: findings.length, nodeCount: sceneNodesById.size }
        } catch (error) {
          console.warn('[export] DESIGN.md canvas audit skipped', error)
        }

        files['DESIGN.md'] = buildDjangoDesignMd({
          fileName: figma.root.name,
          generatedAt: exportedAt,
          scope: scope.mode === 'frame' ? { mode: 'frame', frameId: scope.frameId } : { mode: scope.mode },
          modules,
          package: {
            // Tauri re-roots the tree: pages render to static src/*.html and partials inline
            // into them — DESIGN.md must describe the files that actually shipped.
            pages: tauriPageHrefs
              ? Object.values(tauriPageHrefs).map((href) => `src/${href}`)
              : project
                ? Object.keys(project.pages)
                : [],
            partials: project && !tauriPageHrefs ? Object.keys(project.partials) : [],
            cssFile: tauriPageHrefs ? `assets/${cssFile}` : cssFile,
            interactionsCss: Boolean(project?.interactionsCss),
            interactionsJs: Boolean(project?.interactionsJs),
            animationsCss: Boolean(motionExport.animation.css),
            animationsJs: Boolean(motionExport.animation.js),
            assetCount: assets.length,
            manualAssets: manualAssets.map((asset) => asset.assetSrc),
          },
          tokens: tokenArtifacts
            ? {
                tree: tokenArtifacts.emitted,
                themes: tokenArtifacts.themes,
                defaultTheme: tokenArtifacts.defaultTheme,
                themeAttribute: tokenEmitOptionsFrom(exportOptions).themeAttribute,
                audit: buildTokenAudit(snapshot as unknown as TokenGraph),
                emitJson: exportOptions.tokens.emitJson,
              }
            : undefined,
          bootstrap: bootstrapArtifacts
            ? {
                fidelity: exportOptions.targetOptions.bootstrapFidelity,
                source: exportOptions.targetOptions.bootstrapSource,
                version: exportOptions.targetOptions.bootstrapVersion,
                matched: bootstrapArtifacts.matched.map((match) => ({ bsVar: match.bsVar, slug: varName(match.leaf.path) })),
                unmatched: bootstrapArtifacts.unmatched,
                themeCss: Boolean(project?.themeCss),
              }
            : undefined,
          componentDocs,
          i18n: {
            entryCount: entries.length,
            sourceLanguage: exportOptions.i18n.sourceLanguage,
            wrapTranslate: exportOptions.i18n.wrapTranslate,
          },
          lint: lintAudit,
        })

        let exportedBy = 'unknown'
        let activeUserCount = 0
        try {
          exportedBy = figma.currentUser?.name ?? 'unknown'
          activeUserCount = figma.activeUsers.length
        } catch { /* permission not granted */ }
        files['export-report.json'] = buildExportReport({
          exportedAt,
          exportedBy,
          activeUserCount,
          scope,
          modules,
          fileCount: Object.keys(files).length,
          manualAssets: manualAssets.length > 0 ? manualAssets.map((a) => a.assetSrc) : undefined,
          // Which emitted spring curves are estimates, and what this file says the estimate
          // should have been — the guessed preset table is the only part of the motion the
          // export cannot derive, so it says so in the package instead of nowhere.
          ...collectSpringReport(nodes),
          // Squircle approximations and effects/fills CSS cannot draw, named per node instead of
          // vanishing into a console nobody reads.
          fidelityNotes: project ? summarizeEmitterNotes(project.notes) : undefined,
          // A frame carrying export settings flattens to a single <img>: a "page" with no text and
          // no links. Saying which pages those are is the difference between a known trade-off and
          // a developer opening the template and wondering where the content went.
          ...(project
            ? (() => {
                const flattenedPages = collectFlattenedPages(project.pages, project.fileNodeIds)
                const figmaFile = buildFigmaFileReference({
                  key: figmaFileKey(),
                  name: figma.root.name,
                  fileNodeIds: project.fileNodeIds,
                })
                return {
                  ...(flattenedPages.length > 0 ? { flattenedPages } : {}),
                  // The package otherwise names no file at all: every other tool in the chain
                  // (Figma's own MCP included) is addressed by fileKey + nodeId, and without them
                  // an emitted template cannot be traced back to the frame it came from.
                  ...(figmaFile.key || Object.keys(figmaFile.pageUrls).length > 0 ? { figmaFile } : {}),
                }
              })()
            : {}),
        })

        try { for (const root of roots) root.setRelaunchData({ reexport: '' }) } catch { /* dev build */ }
        try {
          await figma.saveVersionHistoryAsync(
            `${exportOptions.targetOptions.platform === 'tauri' ? 'Tauri' : 'Django'} export — ${new Date().toISOString()}`,
            `${Object.keys(files).length} file(s), scope: ${scope.mode}`
          )
        } catch (error) { console.warn('[export] saveVersionHistoryAsync skipped', error) }

        // The documents onto the canvas too, when the designer asked for it. Like the audit above,
        // a canvas that refuses must not sink the package: the files still ship, the reason shows.
        if (exportOptions.docs.onCanvas) {
          postToUi({ type: 'EXPORT_PROGRESS', stage: 'docs', percent: 97 })
          try {
            postToUi({ type: 'DOCS_PLACED', ...(await docsToCanvas(files)) })
          } catch (error) {
            postToUi({ type: 'DOCS_ERROR', message: String((error as Error)?.message || error) })
          }
        }

        postToUi({ type: 'EXPORT_PROGRESS', stage: 'done', percent: 100 })
        postToUi({ type: 'FILES_READY', files, manualAssets })
      } catch (error) {
        console.error(`[export] failed during "${stage}"`, error)
        postToUi({
          type: 'EXPORT_ERROR',
          stage,
          message: error instanceof Error ? error.message : String(error),
        })
      }
      break
    }
  }
}

// The designer's own commands run shielded from whatever agent run is in progress (see
// `asPanelCommand`); the agent channel's messages are the run, and go straight through.
figma.ui.onmessage = (msg: PluginMessage | { type: 'PANEL_READY' }) => {
  // This handshake is only for the actual panel, never an agent-callable command.
  if (msg.type === 'PANEL_READY') return asPanelCommand(initializePanel)
  return msg.type.startsWith('AGENT_') ? handleUiMessage(msg) : asPanelCommand(() => handleUiMessage(msg))
}

// The agent side of the same door. Registered from here rather than imported over there: the
// handler already imports the op registry, so the registry reaching back for the handler would
// be a cycle — and this way the channel can only run commands this build actually has.
setUiMessageRunner((message) => handleUiMessage(message as PluginMessage))

/* ------------------------------------------------------------- file mail */

/** The designer's view of the file's mail, pushed to the panel on every change. */
function postMail(): void {
  let items: MailItem[] = []
  let people: Array<{ name: string; address: string; agent: string }> = []
  try {
    items = mailView('user')
    const seen = new Set<string>()
    for (const user of figma.activeUsers) {
      const them = identity(user)
      if (seen.has(them.user)) continue
      seen.add(them.user)
      people.push({ name: them.name, address: them.user, agent: them.agent })
    }
  } catch {
    // Read what there is; an editor without `activeusers` lists nobody.
  }
  const me = mailMe()
  const shown = items.map((item) => ({ ...item, canDecide: !item.decision && mayDecide(item, me) }))
  postToUi({ type: 'MAIL_STATE', me: { name: me.name, address: me.user, agent: me.agent }, people, items: shown, now: Date.now() })
}

if (figma.mode !== 'codegen' && figma.mode !== 'textreview') {
  // Mail arriving while the panel is open says so once, in Figma's own toast; the panel shows it.
  const announced = new Set<string>()
  let first = true
  const arrived = () => {
    let fresh: MailItem[] = []
    try {
      fresh = mailView('user').filter((item) => item.forMe && !item.read && !announced.has(item.id))
    } catch {
      return
    }
    fresh.forEach((item) => announced.add(item.id))
    if (!first && fresh.length > 0) {
      const last = fresh[fresh.length - 1]
      const what = last.kind === 'request' ? 'asks' : 'wrote'
      figma.notify(
        nativeLocale.russian
          ? fresh.length === 1 ? `✉ ${last.from.name} ${last.kind === 'request' ? 'спрашивает' : 'пишет'}: ${last.text.slice(0, 80)}` : `✉ Новых сообщений в файле: ${fresh.length}`
          : fresh.length === 1 ? `✉ ${last.from.name} ${what}: ${last.text.slice(0, 80)}` : `✉ ${fresh.length} new messages in this file`, { timeout: 6000 })
    }
    first = false
  }
  try {
    watchMail(() => {
      arrived()
      postMail()
    })
    arrived()
  } catch (err) {
    console.warn('[mail] cannot watch the mailbox', err)
  }
}
