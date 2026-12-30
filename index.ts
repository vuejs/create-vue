#!/usr/bin/env node

import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  intro,
  outro,
  text,
  confirm,
  multiselect,
  select,
  isCancel,
  cancel,
  log,
  CANCEL_SYMBOL,
} from '@clack/prompts'
import { red, green, cyan, bold, dim } from 'picocolors'

import ejs from 'ejs'

import * as banners from './utils/banners'

import renderTemplate from './utils/renderTemplate'
import {
  postOrderDirectoryTraverse,
  preOrderDirectoryTraverse,
  dotGitDirectoryState,
} from './utils/directoryTraverse'
import generateReadme from './utils/generateReadme'
import getCommand from './utils/getCommand'
import { detectLocale, loadMessages } from './utils/locale'
import { trimBoilerplate, removeCSSImport, emptyRouterConfig } from './utils/trimBoilerplate'
import applyOverrides from './utils/applyOverrides'
import applyVitePlus, { isLaunchedByVitePlus, isVitePlusInstalled } from './utils/vitePlus'
import {
  inferPackageManager,
  getPackageManagerOptions,
  type PackageManager,
} from './utils/packageManager'
import { resolveNeedsTypeScript } from './utils/resolveFeatures'

import cliPackageJson from './package.json' with { type: 'json' }

const versionInfo = `${cliPackageJson.name} v${cliPackageJson.version}`
const locale = detectLocale()
const messages = await loadMessages(fileURLToPath(new URL('./locales', import.meta.url)), locale)

// Vite+ (>= 1.6.0) sets `VP_USER_AGENT` when `vp create` spawns this CLI.
// In that case Vite+ is implied, so the other prompts still run but the
// Vite+ / linter / formatter entries are hidden.
const launchedByVitePlus = isLaunchedByVitePlus()
// Otherwise only offer Vite+ in the prompts when a global `vp` binary is
// available; users without Vite+ installed should see no change in the
// prompts. (The explicit `--vite-plus` flag works regardless.)
const shouldOfferVitePlus = !launchedByVitePlus && isVitePlusInstalled()

const FEATURE_FLAGS = [
  'default',
  'ts',
  'typescript',
  'jsx',
  'router',
  'vue-router',
  'pinia',
  'tests',
  'with-tests',
  'vitest',
  'cypress',
  'playwright',
  'eslint',
  'prettier',
  'eslint-with-prettier',
  'oxlint',
  'oxfmt',
  'vue-rc',
  // Kept as a compatibility alias for the former Vue 3.6 beta feature.
  'vue-beta',
  'tsgo',
  'vite-plus',
] as const

const FEATURE_OPTIONS = [
  {
    value: 'jsx',
    label: messages.needsJsx.message,
  },
  {
    value: 'router',
    label: messages.needsRouter.message,
  },
  {
    value: 'pinia',
    label: messages.needsPinia.message,
  },
  {
    value: 'vitest',
    label: messages.needsVitest.message,
  },
  {
    value: 'e2e',
    label: messages.needsE2eTesting.message,
  },
  {
    value: 'eslint',
    label: messages.needsEslint.message,
  },
  {
    value: 'prettier',
    label: messages.needsPrettier.message,
  },
] as const
const EXPERIMENTAL_FEATURE_OPTIONS = [
  {
    value: 'oxfmt',
    label: messages.needsOxfmt.message,
  },
  {
    value: 'vue-rc',
    label: messages.needsVueRc.message,
  },
  {
    value: 'tsgo',
    label: messages.needsTsgo.message,
  },
  {
    value: 'vite-plus',
    label: messages.needsVitePlus.message,
  },
] as const

type PromptResult = {
  projectName?: string
  shouldOverwrite?: boolean
  packageName?: string
  needsTypeScript?: boolean
  features?: (typeof FEATURE_OPTIONS)[number]['value'][]
  e2eFramework?: 'cypress' | 'playwright'
  experimentFeatures?: (typeof EXPERIMENTAL_FEATURE_OPTIONS)[number]['value'][]
  needsBareboneTemplates?: boolean
  packageManager?: PackageManager
}

function isValidPackageName(projectName) {
  return /^(?:@[a-z0-9-*~][a-z0-9-*._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(projectName)
}

function toValidPackageName(projectName) {
  return projectName
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/^[._]/, '')
    .replace(/[^a-z0-9-~]+/g, '-')
}

function canSkipEmptying(dir: string) {
  if (!fs.existsSync(dir)) {
    return true
  }

  const files = fs.readdirSync(dir)
  if (files.length === 0) {
    return true
  }
  if (files.length === 1 && files[0] === '.git') {
    dotGitDirectoryState.hasDotGitDirectory = true
    return true
  }

  return false
}

function emptyDir(dir) {
  if (!fs.existsSync(dir)) {
    return
  }

  postOrderDirectoryTraverse(
    dir,
    (dir) => fs.rmdirSync(dir),
    (file) => fs.unlinkSync(file),
  )
}

async function unwrapPrompt<T>(maybeCancelPromise: Promise<T | typeof CANCEL_SYMBOL>): Promise<T> {
  const result = await maybeCancelPromise

  if (isCancel(result)) {
    cancel(red('✖') + ` ${messages.errors.operationCancelled}`)
    process.exit(0)
  }

  return result
}

const helpMessage = `\
Usage: create-vue [FEATURE_FLAGS...] [OPTIONS...] [DIRECTORY]

Create a new Vue.js project.
Runs in interactive mode if started without feature flags, or if DIRECTORY is missing or not a valid package name.

Options:
  --force
    Create the project even if the directory is not empty.
  --bare
    Create a barebone project without example code.
  --help
    Display this help message.
  --version
    Display the version number of this CLI.

Available feature flags:
  --default
    Create a project with the default configuration without any additional features.
  --ts, --typescript
    Add TypeScript support.
  --jsx
    Add JSX support.
  --router, --vue-router
    Add Vue Router for SPA development.
  --pinia
    Add Pinia for state management.
  --vitest
    Add Vitest for unit testing.
  --cypress
    Add Cypress for end-to-end testing.
    If used without ${cyan('--vitest')}, it will also add Cypress Component Testing.
  --playwright
    Add Playwright for end-to-end testing.
  --eslint
    Add ESLint for code quality.
  --prettier
    Add Prettier for code formatting.
  --oxfmt
    Add Oxfmt for code formatting.
  --vue-rc
    Use Vue 3.6 Release Candidate. Requires specifying a package manager in interactive mode.
  --tsgo
    Add TypeScript support using typescript-native-bridge (tsgo).
    Requires specifying a package manager in interactive mode.
  --vite-plus
    Use Vite+ (vp) as the unified toolchain, bundling Vite, Vitest, Oxlint
    and Oxfmt into a single dependency. Requires specifying a package manager
    in interactive mode.

Unstable feature flags:
  --tests, --with-tests
    Add both unit testing and end-to-end testing support.
    Currently equivalent to ${cyan('--vitest --cypress')}, but may change in the future.

Deprecated feature flags:
  --eslint-with-prettier
    Please use ${cyan('--eslint --prettier')} instead.
  --oxlint
    Oxlint is now always included when ESLint is selected.
`

function formatReleaseInfo() {
  const match = /^\d+\.(\d{4})(\d{2})(\d{2})\./.exec(cliPackageJson.version)
  if (!match) return versionInfo

  const [, year, month, day] = match
  const date = new Date(`${year}-${month}-${day}`)
  // Explicit versions can have an eight-digit minor that isn't a calendar date.
  if (date.getUTCDate() !== Number(day)) return versionInfo

  try {
    const formattedDate = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(date)
    return messages.infos.templateAsOf.replace('{date}', `${formattedDate} (UTC)`)
  } catch {
    // Some runtimes ship without locale-aware date formatting.
    return versionInfo
  }
}

async function init() {
  const cwd = process.cwd()
  const args = process.argv.slice(2)

  // // alias is not supported by parseArgs so we declare all the flags altogether
  const flags = [...FEATURE_FLAGS, 'force', 'bare', 'help', 'version'] as const
  type CLIOptions = {
    [key in (typeof flags)[number]]: { readonly type: 'boolean' }
  }
  const options = Object.fromEntries(flags.map((key) => [key, { type: 'boolean' }])) as CLIOptions

  const { values: argv, positionals } = parseArgs({
    args,
    options,
    strict: true,
    allowPositionals: true,
  })

  if (argv.help) {
    console.log(helpMessage)
    process.exit(0)
  }

  if (argv.version) {
    console.log(versionInfo)
    process.exit(0)
  }

  // if any of the feature flags is set, we would skip the feature prompts
  const isFeatureFlagsUsed = FEATURE_FLAGS.some((flag) => typeof argv[flag] === 'boolean')

  let targetDir = positionals[0]
  const defaultProjectName = targetDir || 'vue-project'

  const forceOverwrite = argv.force

  // Infer package manager from user agent early so we can use it in prompts
  const inferredPackageManager = inferPackageManager()

  const result: PromptResult = {
    projectName: defaultProjectName,
    shouldOverwrite: forceOverwrite,
    packageName: defaultProjectName,
    features: [],
    e2eFramework: undefined,
    experimentFeatures: [],

    // TODO: default to true sometime in the future
    needsBareboneTemplates: false,
  }

  intro(
    process.stdout.isTTY && process.stdout.getColorDepth() > 8
      ? banners.gradientBanner
      : banners.defaultBanner,
  )
  log.message(dim(formatReleaseInfo()), { spacing: 0 })

  if (!targetDir) {
    const _result = await unwrapPrompt(
      text({
        message: messages.projectName.message,
        placeholder: defaultProjectName,
        defaultValue: defaultProjectName,
        validate: (value) =>
          !value || value.trim().length > 0 ? undefined : messages.projectName.invalidMessage,
      }),
    )
    const projectName = _result?.trim() || defaultProjectName
    targetDir = result.projectName = result.packageName = projectName
  }

  if (!canSkipEmptying(targetDir) && !forceOverwrite) {
    const overwrite = await unwrapPrompt(
      select({
        message: `${
          targetDir === '.'
            ? messages.shouldOverwrite.dirForPrompts.current
            : `${messages.shouldOverwrite.dirForPrompts.target} "${targetDir}"`
        } ${messages.shouldOverwrite.message}`,
        options: [
          { value: 'remove', label: messages.shouldOverwrite.selectOptions!.remove.title },
          { value: 'cancel', label: messages.shouldOverwrite.selectOptions!.cancel.title },
          { value: 'ignore', label: messages.shouldOverwrite.selectOptions!.ignore.title },
        ],
      }),
    )

    if (overwrite === 'cancel') {
      cancel(red('✖') + ` ${messages.errors.operationCancelled}`)
      process.exit(0)
    }

    result.shouldOverwrite = overwrite === 'remove'
  }

  const defaultPackageName = targetDir === '.' ? path.basename(cwd) : targetDir
  if (!isValidPackageName(defaultPackageName)) {
    result.packageName = await unwrapPrompt(
      text({
        message: messages.packageName.message,
        initialValue: toValidPackageName(defaultPackageName),
        validate: (value) =>
          isValidPackageName(value) ? undefined : messages.packageName.invalidMessage,
      }),
    )
  } else {
    result.packageName = defaultPackageName
  }

  if (!isFeatureFlagsUsed) {
    result.needsTypeScript = await unwrapPrompt(
      confirm({
        message: messages.needsTypeScript.message,
        initialValue: true,
      }),
    )

    // When spawned by `vp create`, Vite+ provides linting and formatting, so
    // the ESLint / Prettier entries are hidden altogether.
    const featureOptions = launchedByVitePlus
      ? FEATURE_OPTIONS.filter(({ value }) => value !== 'eslint' && value !== 'prettier')
      : FEATURE_OPTIONS
    result.features = await unwrapPrompt(
      multiselect({
        message: `${messages.featureSelection.message} ${dim(messages.featureSelection.hint)}`,
        options: featureOptions,
        required: false,
      }),
    )

    if (result.features.includes('e2e')) {
      const hasVitest = result.features.includes('vitest')
      result.e2eFramework = await unwrapPrompt(
        select({
          message: `${messages.e2eSelection.message} ${dim(messages.e2eSelection.hint)}`,
          options: [
            {
              value: 'playwright',
              label: messages.e2eSelection.selectOptions.playwright.title,
              hint: messages.e2eSelection.selectOptions.playwright.desc,
            },
            {
              value: 'cypress',
              label: messages.e2eSelection.selectOptions.cypress.title,
              hint: hasVitest
                ? messages.e2eSelection.selectOptions.cypress.desc
                : messages.e2eSelection.selectOptions.cypress.hintOnComponentTesting!,
            },
          ],
        }),
      )
    }
    const experimentalFeatureOptions = EXPERIMENTAL_FEATURE_OPTIONS.filter(({ value }) => {
      // tsgo replaces TypeScript, so it's only offered when TypeScript is enabled
      if (value === 'tsgo') {
        return result.needsTypeScript
      }
      // Vite+ is only offered when a `vp` binary is installed (and is hidden
      // when spawned by `vp create`, where it is implied)
      if (value === 'vite-plus') {
        return shouldOfferVitePlus
      }
      // Oxfmt is implied by Vite+ when spawned by `vp create`
      if (value === 'oxfmt') {
        return !launchedByVitePlus
      }
      return true
    })
    result.experimentFeatures = await unwrapPrompt(
      multiselect({
        message: `${messages.needsExperimentalFeatures.message} ${dim(messages.needsExperimentalFeatures.hint)}`,
        options: experimentalFeatureOptions,
        required: false,
      }),
    )

    // Ask for package manager if Vue 3.6 RC, tsgo or Vite+ is selected (needed for correct overrides)
    if (
      result.experimentFeatures.includes('vue-rc') ||
      result.experimentFeatures.includes('tsgo') ||
      result.experimentFeatures.includes('vite-plus')
    ) {
      const packageManagerOptions = getPackageManagerOptions(inferredPackageManager).map((pm) => ({
        value: pm,
        label: pm,
      }))

      result.packageManager = await unwrapPrompt(
        select({
          message: `${messages.packageManagerSelection.message} ${dim(messages.packageManagerSelection.hint)}`,
          options: packageManagerOptions,
        }),
      )
    }
  }

  if (argv.bare) {
    result.needsBareboneTemplates = true
  } else if (!isFeatureFlagsUsed) {
    result.needsBareboneTemplates = await unwrapPrompt(
      confirm({
        message: messages.needsBareboneTemplates.message,
        // TODO: default to true sometime in the future
        initialValue: false,
      }),
    )
  }

  const { features, experimentFeatures, needsBareboneTemplates } = result

  const needsTypeScript = resolveNeedsTypeScript(argv, result.needsTypeScript)
  const needsJsx = argv.jsx || features.includes('jsx')
  const needsRouter = argv.router || argv['vue-router'] || features.includes('router')
  const needsPinia = argv.pinia || features.includes('pinia')
  const needsVitest = argv.vitest || argv.tests || argv['with-tests'] || features.includes('vitest')
  let needsEslint = argv.eslint || argv['eslint-with-prettier'] || features.includes('eslint')
  let needsPrettier = argv.prettier || argv['eslint-with-prettier'] || features.includes('prettier')
  let needsOxfmt = experimentFeatures.includes('oxfmt') || argv['oxfmt']
  const needsVueRc = experimentFeatures.includes('vue-rc') || argv['vue-rc'] || argv['vue-beta']
  // tsgo replaces the `typescript` package, so it only makes sense with TypeScript enabled
  const needsTsgo = needsTypeScript && (experimentFeatures.includes('tsgo') || argv.tsgo)
  const needsVitePlus =
    launchedByVitePlus || experimentFeatures.includes('vite-plus') || argv['vite-plus']

  if (needsVitePlus) {
    // `vp lint` is Oxlint-only and `vp fmt` is Oxfmt, so ESLint, Prettier and
    // the standalone Oxfmt template are dropped on this path.
    const conflictingFlags = (
      ['eslint', 'eslint-with-prettier', 'prettier', 'oxfmt'] as const
    ).filter((flag) => argv[flag])
    if (conflictingFlags.length > 0) {
      log.warn(
        `${messages.warnings.vitePlusIgnoresFlags} ${conflictingFlags
          .map((flag) => `--${flag}`)
          .join(', ')}`,
      )
    } else if (needsEslint || needsPrettier || needsOxfmt) {
      // Selected in the prompts, before Vite+ was chosen.
      log.info(messages.infos.vitePlusReplacesLintFormat)
    }
    needsEslint = false
    needsPrettier = false
    needsOxfmt = false
  }

  const { e2eFramework } = result
  const needsCypress =
    argv.cypress || argv.tests || argv['with-tests'] || e2eFramework === 'cypress'
  const needsCypressCT = needsCypress && !needsVitest
  const needsPlaywright = argv.playwright || e2eFramework === 'playwright'

  const root = path.join(cwd, targetDir)

  if (fs.existsSync(root) && result.shouldOverwrite) {
    emptyDir(root)
  } else if (!fs.existsSync(root)) {
    fs.mkdirSync(root)
  }

  console.log(`\n${messages.infos.scaffolding} ${root}...`)

  const pkg = { name: result.packageName, version: '0.0.0' }
  fs.writeFileSync(path.resolve(root, 'package.json'), JSON.stringify(pkg, null, 2))

  const templateRoot = fileURLToPath(new URL('./template', import.meta.url))
  const callbacks = []
  const render = function render(templateName) {
    const templateDir = path.resolve(templateRoot, templateName)
    renderTemplate(templateDir, root, callbacks)
  }
  // Render base template
  render('base')
  callbacks.push(async (dataStore) => {
    // Feature flags for the `vite.config` EJS template. Runs after the
    // template's own `.data.mjs` callback, so the plugin data is preserved.
    const viteConfigPath = path.resolve(root, 'vite.config.js')
    dataStore[viteConfigPath] = {
      ...dataStore[viteConfigPath],
      needsTypeScript,
      needsVitePlus,
      needsVitest,
    }
  })

  // Add configs.
  if (needsJsx) {
    render('config/jsx')
  }
  if (needsRouter) {
    render('config/router')
  }
  if (needsPinia) {
    render('config/pinia')
  }
  if (needsVitest) {
    render('config/vitest')
    callbacks.push(async (dataStore) => {
      const specPath = path.resolve(root, 'src/components/__tests__/HelloWorld.spec.js')
      dataStore[specPath] = { needsVitePlus }
    })
    if (needsVitePlus) {
      // Vite+ recommends against a separate `vitest.config.*`; unit tests are
      // configured in the `test` block of `vite.config` instead.
      fs.rmSync(path.resolve(root, 'vitest.config.js.ejs'))
    } else {
      callbacks.push(async (dataStore) => {
        const vitestConfigPath = path.resolve(root, 'vitest.config.js')
        dataStore[vitestConfigPath] = { needsTypeScript }
      })
    }
  }
  if (needsVitePlus) {
    render('config/vite-plus')
  }
  if (needsCypress) {
    render('config/cypress')
  }
  if (needsCypressCT) {
    render('config/cypress-ct')
  }
  if (needsPlaywright) {
    render('config/playwright')
  }
  if (needsTypeScript) {
    render('config/typescript')
    if (needsTsgo) {
      render('config/tsgo')
    }

    // Render tsconfigs
    render('tsconfig/base')
    // The content of the root `tsconfig.json` is a bit complicated,
    // So here we are programmatically generating it.
    const rootTsConfig = {
      // It doesn't target any specific files because they are all configured in the referenced ones.
      files: [],
      // All templates contain at least a `.node` and a `.app` tsconfig.
      references: [
        {
          path: './tsconfig.node.json',
        },
        {
          path: './tsconfig.app.json',
        },
      ],
    }
    if (needsCypress) {
      render('tsconfig/cypress')
    }
    if (needsCypressCT) {
      render('tsconfig/cypress-ct')
      // Cypress Component Testing needs a standalone tsconfig.
      rootTsConfig.references.push({
        path: './tsconfig.cypress-ct.json',
      })
    }
    if (needsPlaywright) {
      render('tsconfig/playwright')
    }
    if (needsVitest) {
      render('tsconfig/vitest')
      // Vitest needs a standalone tsconfig.
      rootTsConfig.references.push({
        path: './tsconfig.vitest.json',
      })
    }
    fs.writeFileSync(
      path.resolve(root, 'tsconfig.json'),
      JSON.stringify(rootTsConfig, null, 2) + '\n',
      'utf-8',
    )
  }

  // Render ESLint config
  if (needsEslint) {
    render('linting/base')

    if (needsTypeScript) {
      render('linting/core/ts')
    } else {
      render('linting/core/js')
    }

    if (needsCypress) {
      render('linting/cypress')
    }
    if (needsCypressCT) {
      render('linting/cypress-ct')
    }
    if (needsPlaywright) {
      render('linting/playwright')
    }
    if (needsVitest) {
      render('linting/vitest')
    }

    // These configs only disable rules, so they should be applied last.
    render('linting/oxlint')
    // Provide data for the oxlintrc.json template
    callbacks.push(async (dataStore) => {
      const oxlintrcPath = path.resolve(root, '.oxlintrc.json')
      dataStore[oxlintrcPath] = { needsTypeScript, needsVitest }
    })
    if (needsPrettier || needsOxfmt) {
      render('linting/formatter')
    }
  }

  if (needsOxfmt) {
    render('formatting/oxfmt')
  } else if (needsPrettier) {
    render('formatting/prettier')
  }

  // Render code template.
  // prettier-ignore
  const codeTemplate =
    (needsTypeScript ? 'typescript-' : '') +
    (needsRouter ? 'router' : 'default')
  render(`code/${codeTemplate}`)

  // Render entry file (main.js/ts).
  if (needsPinia && needsRouter) {
    render('entry/router-and-pinia')
  } else if (needsPinia) {
    render('entry/pinia')
  } else if (needsRouter) {
    render('entry/router')
  } else {
    render('entry/default')
  }

  // Render barebone templates before the EJS pass, so that `.ejs` files
  // they contribute (e.g. the bare Vitest spec) are rendered as well.
  if (needsBareboneTemplates) {
    trimBoilerplate(root)
    render('bare/base')
    // TODO: refactor the `render` utility to avoid this kind of manual mapping?
    if (needsTypeScript) {
      render('bare/typescript')
    }
    if (needsVitest) {
      render('bare/vitest')
      callbacks.push(async (dataStore) => {
        const specPath = path.resolve(root, 'src/__tests__/App.spec.js')
        dataStore[specPath] = { needsVitePlus }
      })
    }
    if (needsCypressCT) {
      render('bare/cypress-ct')
    }
  }

  // An external data store for callbacks to share data
  const dataStore = {}
  // Process callbacks
  for (const cb of callbacks) {
    await cb(dataStore)
  }

  // EJS template rendering
  preOrderDirectoryTraverse(
    root,
    () => {},
    (filepath) => {
      if (filepath.endsWith('.ejs')) {
        const template = fs.readFileSync(filepath, 'utf-8')
        const dest = filepath.replace(/\.ejs$/, '')
        const content = ejs.render(template, dataStore[dest])

        fs.writeFileSync(dest, content)
        fs.unlinkSync(filepath)
      }
    },
  )

  // Cleanup.

  // We try to share as many files between TypeScript and JavaScript as possible.
  // If that's not possible, we put `.ts` version alongside the `.js` one in the templates.
  // So after all the templates are rendered, we need to clean up the redundant files.
  // (Currently it's only `cypress/plugin/index.ts`, but we might add more in the future.)
  // (Or, we might completely get rid of the plugins folder as Cypress 10 supports `cypress.config.ts`)

  if (needsTypeScript) {
    // Convert the JavaScript template to the TypeScript
    // Check all the remaining `.js` files:
    //   - If the corresponding TypeScript version already exists, remove the `.js` version.
    //   - Otherwise, rename the `.js` file to `.ts`
    // Remove `jsconfig.json`, because we already have tsconfig.json
    // `jsconfig.json` is not reused, because we use solution-style `tsconfig`s, which are much more complicated.
    preOrderDirectoryTraverse(
      root,
      () => {},
      (filepath) => {
        if (filepath.endsWith('.js')) {
          const tsFilePath = filepath.replace(/\.js$/, '.ts')
          if (fs.existsSync(tsFilePath)) {
            fs.unlinkSync(filepath)
          } else {
            fs.renameSync(filepath, tsFilePath)
          }
        } else if (path.basename(filepath) === 'jsconfig.json') {
          fs.unlinkSync(filepath)
        }
      },
    )

    // Rename entry in `index.html`
    const indexHtmlPath = path.resolve(root, 'index.html')
    const indexHtmlContent = fs.readFileSync(indexHtmlPath, 'utf8')
    fs.writeFileSync(indexHtmlPath, indexHtmlContent.replace('src/main.js', 'src/main.ts'))
  } else {
    // Remove all the remaining `.ts` files
    preOrderDirectoryTraverse(
      root,
      () => {},
      (filepath) => {
        if (filepath.endsWith('.ts')) {
          fs.unlinkSync(filepath)
        }
      },
    )
  }

  if (needsBareboneTemplates) {
    removeCSSImport(root, needsTypeScript, needsCypressCT)
    if (needsRouter) {
      emptyRouterConfig(root, needsTypeScript)
    }
  }

  // Use the package manager selected by user for the version overrides, or inferred from user agent
  const packageManager = result.packageManager ?? inferredPackageManager

  // Apply version overrides for experimental features (Vue 3.6 RC, tsgo, Vite+) if enabled
  if (needsVueRc || needsTsgo || needsVitePlus) {
    const pkgPath = path.resolve(root, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
    if (needsVitePlus) {
      applyVitePlus(pkg, { needsTypeScript, needsVitest })
    }
    applyOverrides(root, packageManager, pkg, {
      vueRc: needsVueRc,
      tsgo: needsTsgo,
      vitePlus: needsVitePlus,
    })
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  }

  // README generation
  fs.writeFileSync(
    path.resolve(root, 'README.md'),
    generateReadme({
      projectName: result.projectName ?? result.packageName ?? defaultProjectName,
      packageManager,
      needsTypeScript,
      needsTsgo,
      needsVitest,
      needsCypress,
      needsPlaywright,
      needsCypressCT,
      needsEslint,
      needsVitePlus,
    }),
  )

  let outroMessage = `${messages.infos.done}\n\n`
  if (root !== cwd) {
    const cdProjectName = path.relative(cwd, root)
    outroMessage += `   ${bold(green(`cd ${cdProjectName.includes(' ') ? `"${cdProjectName}"` : cdProjectName}`))}\n`
  }
  outroMessage += `   ${bold(green(getCommand(packageManager, 'install')))}\n`
  if (needsPrettier || needsOxfmt || needsVitePlus) {
    outroMessage += `   ${bold(green(getCommand(packageManager, 'format')))}\n`
  }
  outroMessage += `   ${bold(green(getCommand(packageManager, 'dev')))}\n`

  if (needsTsgo && packageManager === 'nub') {
    outroMessage += `
${dim('|')} ${messages.warnings.tsgoNubReleaseAge}
`
  }

  if (!dotGitDirectoryState.hasDotGitDirectory) {
    outroMessage += `
${dim('|')} ${messages.infos.optionalGitCommand}

   ${bold(green('git init && git add -A && git commit -m "initial commit"'))}`
  }

  outro(outroMessage)
}

init().catch((e) => {
  console.error(e)
  process.exit(1)
})
