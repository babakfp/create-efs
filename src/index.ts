import { styleText } from "node:util"
import { spinner as createSpinner } from "@clack/prompts"
import { Downloader } from "nodejs-file-downloader"
import {
    copyDir,
    copyFile,
    editFile,
    editJson,
    exec,
    exists,
    join,
    makeDir,
    readDir,
    readJson,
    removeDir,
    rename,
    toPosix,
    writeFile,
} from "./helpers/node/index.js"
import { appendLines, prependLines } from "./utilities/appendLines.js"
import { fetchPbLatestReleaseAssets } from "./utilities/fetchPbLatestReleaseAssets.js"
import { isVsCodeTerminal } from "./utilities/isVsCodeTerminal.js"
import { createPrompter } from "./utilities/prompter.js"
import { unZip } from "./utilities/unZip.js"

const isNode = !process.env.npm_config_user_agent
const isPnpm = !!process.env.npm_config_user_agent?.includes("pnpm")
/** Current module directory. */
const cmd = isNode ? process.cwd() : join(import.meta.dirname, "..")

const prompts: {
    namePath: string
    db: boolean
    realtimeDb: boolean
    markdown: boolean
    env: boolean
    svelteAdapter: (typeof SVELTE_ADAPTERS)[keyof typeof SVELTE_ADAPTERS]
    scaffold: boolean
    git: boolean
} = {
    namePath: "",
    db: false,
    realtimeDb: false,
    markdown: false,
    env: false,
    svelteAdapter: "@sveltejs/adapter-auto",
    scaffold: false,
    git: true,
}

const { version }: { version: string } = await readJson(
    join(cmd, "package.json"),
)

const prompter = await createPrompter()
const spinner = createSpinner()

prompter.intro(
    `${styleText(["bgCyan", "black"], ` Easy Full Stack `)}  v${version}`,
    true,
)

if (!isNode && !isPnpm) {
    prompter.exit("Only PNPM is supported.")
}

prompts.namePath = await prompter.text({
    message: "Path",
    placeholder: "Hit Enter to use the current directory.",
})

const appCwd = join(process.cwd(), prompts.namePath)

if (exists(appCwd)) {
    if ((await readDir(appCwd)).length) {
        const dirNotEmpty = await prompter.radio({
            message: "Directory is not empty",
            options: [
                { label: "Exit", value: "exit" },
                {
                    label: "Delete!",
                    value: "delete",
                    hint: ` ${toPosix(appCwd)} `,
                },
            ],
        })

        if (dirNotEmpty === "exit") {
            prompter.exit("Exited.")
        } else if (dirNotEmpty === "delete") {
            spinner.start("Deleting")
            await removeDir(appCwd)
            spinner.stop("Deleted.")
        }
    }
}

prompts.db = await prompter.confirm({
    message: "Database",
    initialValue: prompts.db,
})

const clientCwd = !prompts.db ? appCwd : join(appCwd, "client")

if (prompts.db) {
    prompts.realtimeDb = await prompter.confirm({
        message: "Realtime Database",
        initialValue: prompts.realtimeDb,
    })
} else {
    prompts.env = await prompter.confirm({
        message: "Env",
        initialValue: prompts.env,
    })
}

prompts.markdown = await prompter.confirm({
    message: "Markdown",
    initialValue: prompts.markdown,
})

const SVELTE_ADAPTERS = {
    Auto: "@sveltejs/adapter-auto",
    Netlify: "@sveltejs/adapter-netlify",
    Node: "@sveltejs/adapter-node",
    Static: "@sveltejs/adapter-static",
    Vercel: "@sveltejs/adapter-vercel",
} as const

prompts.svelteAdapter = await prompter.radio({
    message: "Adapter",
    options: Object.entries(SVELTE_ADAPTERS).map(([label, value]) => ({
        label,
        value,
    })),
})

prompts.scaffold = await prompter.confirm({
    message: "Scaffold",
    initialValue: prompts.scaffold,
})

prompts.git = await prompter.confirm({
    message: "Git",
    initialValue: prompts.git,
})

// Fetch PocketBase releases

const pbLatestReleaseAssets: Awaited<
    ReturnType<typeof fetchPbLatestReleaseAssets>
> = []
let selectedPbReleaseName = ""

if (prompts.db) {
    try {
        spinner.start("Fetching latest PocketBase release assets")
        pbLatestReleaseAssets.push(...(await fetchPbLatestReleaseAssets()))
        spinner.stop("Fetched PocketBase release assets.")

        selectedPbReleaseName = pbLatestReleaseAssets[0].name

        if (pbLatestReleaseAssets.length > 1) {
            selectedPbReleaseName = await prompter.radio({
                message: "Choose based on your OS",
                options: pbLatestReleaseAssets.map((asset) => ({
                    label: asset.name,
                    value: asset.name,
                })),
            })
        }
    } catch (e) {
        spinner.error("Couldn't fetch PocketBase release.")
        prompter.exit("Exited.")
    }
}

if (prompts.namePath !== "" && !exists(appCwd)) {
    await makeDir(appCwd)
}

await copyDir(join(cmd, "templates", "SvelteKit"), clientCwd)

if (!isVsCodeTerminal()) {
    await removeDir(join(clientCwd, ".vscode"))
}

// These files are prefix because they are ignored by the NPM registry. https://docs.npmjs.com/cli/v10/configuring-npm/package-json#files
await rename(join(clientCwd, "..gitignore"), join(clientCwd, ".gitignore"))

if (prompts.db || (!prompts.db && prompts.env)) {
    await editFile(join(clientCwd, ".gitignore"), (content) =>
        appendLines(content, "/.svelte-kit/", [
            "/.env",
            "/.env.*",
            "!/.env.example",
        ]),
    )
}

if (!prompts.db && prompts.env) {
    await writeFile(join(clientCwd, ".env"), "")
    await writeFile(join(clientCwd, ".env.example"), "")
}

if (prompts.db) {
    await copyDir(join(cmd, "templates", "PocketBase Client"), clientCwd)

    // ---

    const envPublicPrefix = prompts.realtimeDb ? "PUBLIC_" : ""

    const getEnvFileContent = () => {
        const defaultUrl = "http://127.0.0.1:8090"

        const content =
            [
                `${envPublicPrefix}PB_URL="${defaultUrl}" # Used to connect to DB and PocketBase type generation CLI`,
                `PB_EMAIL="" # Used for PocketBase type generation CLI`,
                `PB_PASSWORD="" # Used for PocketBase type generation CLI`,
            ].join("\n") + "\n"

        return content
    }

    await writeFile(join(clientCwd, ".env"), getEnvFileContent())
    await writeFile(join(clientCwd, ".env.example"), getEnvFileContent())

    // --- PocketBase

    await copyDir(join(cmd, "templates", "PocketBase"), appCwd)

    // --- Download PocketBase Executable

    const pbVersion = selectedPbReleaseName.split("_")[1]

    await editFile(join(appCwd, "storage", "Dockerfile"), (content) =>
        content.replace(
            "ARG PB_VERSION=0.22.12",
            `ARG PB_VERSION=${pbVersion}`,
        ),
    )

    const downloadUrl = pbLatestReleaseAssets.filter(
        (asset) => asset.name === selectedPbReleaseName,
    )[0].downloadUrl

    const downloader = new Downloader({
        url: downloadUrl,
        directory: join(appCwd, "storage"),
    })

    let isDownloadSeccessful = false

    try {
        spinner.start("Downloading PocketBase")
        await downloader.download()
        spinner.stop("Downloaded PocketBase.")

        isDownloadSeccessful = true
    } catch {
        spinner.error("Couldn't download PocketBase.")
        prompter.exit("Exited.")
    }

    if (isDownloadSeccessful) {
        await unZip(join(appCwd, "storage", selectedPbReleaseName))
    }

    // --- PocketBase Type Generation

    const typeGenOutputPath = join(
        "src",
        prompts.realtimeDb ? "" : "server",
        "pb",
        "types.ts",
    )

    const pbTypeGenScript = {
        key: "pb-types",
        value: `pocketbase-types -o ${toPosix(typeGenOutputPath)}`,
    }

    await editJson(join(clientCwd, "package.json"), (json) => {
        json.scripts[pbTypeGenScript.key] = pbTypeGenScript.value
        return json
    })
}

// Markdown
if (prompts.markdown) {
    await editFile(join(clientCwd, "vite.config.ts"), (content) => {
        content = appendLines(
            content,
            `import { vitePreprocess } from "@sveltejs/vite-plugin-svelte"`,
            [`import { EXTENSIONS, mdxPreprocess } from "mdx-svelte"`],
        )

        content = appendLines(content, `export default {`, [
            `    extensions: EXTENSIONS,`,
        ])
        content = content.replace(
            `vitePreprocess()`,
            `[mdxPreprocess(), vitePreprocess()]`,
        )
        return content
    })
}

// ---

if (prompts.svelteAdapter !== SVELTE_ADAPTERS.Auto) {
    await editFile(join(clientCwd, "vite.config.ts"), (content) =>
        content.replace(SVELTE_ADAPTERS.Auto, prompts.svelteAdapter),
    )

    // ---

    await editFile(join(clientCwd, ".gitignore"), (content) => {
        const lines: string[] = []

        if (
            prompts.svelteAdapter === "@sveltejs/adapter-node"
            || prompts.svelteAdapter === "@sveltejs/adapter-static"
        ) {
            lines.push("/build/")
        } else if (prompts.svelteAdapter === "@sveltejs/adapter-vercel") {
            lines.push("/.vercel/")
        } else if (prompts.svelteAdapter === "@sveltejs/adapter-netlify") {
            lines.push("/.netlify/")
        }

        return appendLines(content, "/.svelte-kit/", lines)
    })

    // ---

    if (prompts.svelteAdapter === "@sveltejs/adapter-static") {
        await writeFile(
            join(clientCwd, "/src/routes/+layout.ts"),
            "export const prerender = true\n",
        )
    }
}

if (prompts.scaffold) {
    await copyFile(
        join(cmd, "templates", "SvelteKit Simple Scaffold", "src", "app.html"),
        join(clientCwd, "src", "app.html"),
    )
    await copyFile(
        join(
            cmd,
            "templates",
            "SvelteKit Simple Scaffold",
            "src",
            "error.html",
        ),
        join(clientCwd, "src", "error.html"),
    )
    await copyFile(
        join(cmd, "templates", "SvelteKit Simple Scaffold", "src", "app.css"),
        join(clientCwd, "src", "app.css"),
    )
    await copyDir(
        join(cmd, "templates", "SvelteKit Simple Scaffold", "static"),
        join(clientCwd, "static"),
    )

    await copyDir(
        join(cmd, "templates", "SvelteKit Simple Scaffold", "src", "assets"),
        join(clientCwd, "src", "assets"),
    )
    await editFile(
        join(clientCwd, "src", "routes", "+layout.svelte"),
        (content) => {
            content = appendLines(content, `import "#/app.css"`, [
                `    import IconDark from "#/assets/IconDark.svg"`,
                `    import IconDarkDev from "#/assets/IconDarkDev.svg"`,
                `    import IconLight from "#/assets/IconLight.svg"`,
                `    import IconLightDev from "#/assets/IconLightDev.svg"`,
            ])

            content = appendLines(content, `</script>`, [
                ``,
                `<svelte:head>`,
                `    <link`,
                `        rel="icon"`,
                `        href={import.meta.env.DEV ? IconLightDev : IconLight}`,
                `        media="(prefers-color-scheme: dark)"`,
                `    />`,
                `    <link`,
                `        rel="icon"`,
                `        href={import.meta.env.DEV ? IconDarkDev : IconDark}`,
                `        media="(prefers-color-scheme: light)"`,
                `    />`,
                `</svelte:head>`,
            ])

            return content
        },
    )
}

try {
    spinner.start("Installing dependencies")

    const pnpmDevDeps = []

    const commands = [`cd ${clientCwd}`]

    if (prompts.db) {
        pnpmDevDeps.push("pocketbase", "pocketbase-types")
    }

    if (prompts.markdown) {
        pnpmDevDeps.push("mdx-svelte")
        pnpmDevDeps.push("mdx-collections-svelte")
    }

    if (prompts.svelteAdapter !== SVELTE_ADAPTERS.Auto) {
        commands.push(`pnpm rm ${SVELTE_ADAPTERS.Auto}`)
        pnpmDevDeps.push(prompts.svelteAdapter)
    }

    if (prompts.scaffold) {
        pnpmDevDeps.push("remeda")
    }

    if (pnpmDevDeps.length) {
        commands.push(`pnpm add --prefer-offline -D ${pnpmDevDeps.join(" ")}`)
    }

    commands.push("pnpm up")

    await exec(commands.join(" && "))

    spinner.stop("Installed dependencies.")
} catch (e) {
    await removeDir(appCwd)

    spinner.error("Couldn't install dependencies.")
    prompter.exit("Exited.")
}

if (prompts.git) {
    try {
        spinner.start("Initializing Git")

        await exec(
            [
                `cd ${clientCwd}`,
                "git init",
                "git add .",
                'git commit -m "."',
            ].join(" && "),
        )

        spinner.stop("Initialized Git.")
    } catch (e) {
        spinner.error("Couldn't initialize Git.")
        prompter.exit("Exited.")
    }
}

const learningNotes = []

if (prompts.markdown) {
    learningNotes.push(
        `MDX Svelte: ${styleText("blue", "https://npmjs.com/package/mdx-svelte")}`,
    )
    learningNotes.push(
        `MDX Collections Svelte: ${styleText("blue", "https://npmjs.com/package/mdx-collections-svelte")}`,
    )
}

if (learningNotes.length) {
    prompter.note(
        learningNotes
            .map((note) => `${styleText("gray", "-")} ${note}`)
            .map((note) => (note += "  "))
            .join("\n"),
        "Learn",
    )
}

const nextStepNotes = []

if (appCwd !== process.cwd()) {
    nextStepNotes.push(
        isVsCodeTerminal() ?
            `${styleText("yellow", "code")} ${styleText("gray", "-r")} ${prompts.namePath}`
        :   `${styleText("yellow", "cd")} ${prompts.namePath}`,
    )
}

nextStepNotes.push(`${styleText("yellow", "pnpm")} dev`)

prompter.note(
    nextStepNotes
        .map((note, i) => `${styleText("gray", `${i + 1}.`)} ${note}`)
        .map((note) => (note += "  "))
        .join("\n"),
    "Next steps",
)

prompter.outro("All done.")
