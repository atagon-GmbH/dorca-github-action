/*
 * Copyright (c) 2026.  atagon GmbH.  All rights reserved.
 *
 * This file is part of the atagon codebase and may not be copied,
 *  distributed, or modified without explicit written permission from
 * atagon GmbH. https://www.atagon.com
 */

// Renders the deployment stage log of the CLI (cli/Helpers/DeploymentStepsDisplay.js)
// inside GitHub Actions. The action ships as its own repository, so the renderer
// is kept dependency-free instead of importing the CLI helpers.

import {frontendURL} from "dorca-js-sdk";

const ICONS = {
    pending: "○",
    running: "◐",
    done: "✓",
    failed: "✗"
}
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const FRAME_MS = 120
const MAX_LINES = 20

const HIDDEN_KEYS = new Set(["success", "error", "stepName", "failedAt", "buildDone"])
const CONTEXT = {
    downloadSource: ["source", "source"],
    createCatalog: ["catalog", "catalogId"],
    buildImage: ["build", "buildId"],
    checkDeployment: ["health", "healthCheck"]
}

function useColor(stream) {
    if (process.env.NO_COLOR) return false
    if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0" && process.env.FORCE_COLOR !== "false") return true
    return stream.isTTY === true && process.env.TERM !== "dumb"
}

function createTheme(stream) {
    const enabled = useColor(stream)
    const paint = code => text => enabled ? `\x1b[${code}m${text}\x1b[39m` : String(text)

    return {
        primary: paint("38;2;179;146;240"),
        secondary: paint("38;2;244;244;244"),
        dim: paint("38;2;138;138;138"),
        success: paint("38;2;78;191;113"),
        error: paint("38;2;242;85;85"),
        link: paint("38;2;82;139;255")
    }
}

function terminalLink(stream, text, url) {
    if (!stream.isTTY || process.env.TERM === "dumb") return text
    return `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`
}

function statusOf(step) {
    if (step?.isDone) return step.isSuccessful === true ? "done" : "failed"
    if (step?.isStarted) return "running"
    return "pending"
}

function formatDuration(seconds) {
    if (typeof seconds !== "number" || !Number.isFinite(seconds)) return null

    const abs = Math.abs(seconds)
    if (abs < 1) return `${Math.round(seconds * 1000)}ms`
    if (abs < 60) return `${Number(seconds.toFixed(1))}s`
    if (abs < 3600) return `${Number((seconds / 60).toFixed(1))} min`
    return `${Number((seconds / 3600).toFixed(1))} h`
}

function durationOf(step) {
    if (!step?.isDone) return null

    const doneTs = step.doneTs ?? step.donTs
    if (step.startTs == null || doneTs == null) return null

    return formatDuration(doneTs - step.startTs)
}

function errorOf(step) {
    const error = step?.return?.error
    if (error == null) return null
    if (typeof error === "string") return error

    return error.message ?? JSON.stringify(error)
}

function asText(value) {
    if (value == null) return "—"
    if (typeof value !== "object") return String(value)

    try {
        return JSON.stringify(value)
    } catch {
        return String(value)
    }
}

function truncate(text, maxLength) {
    if (text.length <= maxLength) return text
    return `${text.slice(0, maxLength - 1)}…`
}

function prettyName(step) {
    return String(step.name ?? step.indexKey ?? "step")
        .replace(/^S\d+_/, "")
        .replace(/_+/g, " ")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .trim()
}

// Clears the previous frame so the live view can be redrawn in a terminal.
function createUpdater(stream) {
    let previousLines = 0

    function draw(lines) {
        const output = []

        if (previousLines > 0) {
            output.push(`\x1b[${previousLines}F`)
        }

        for (const line of lines) {
            output.push(`\x1b[2K${line}\n`)
        }

        for (let i = lines.length; i < previousLines; i++) {
            output.push("\x1b[2K\n")
        }

        previousLines = lines.length
        stream.write(output.join(""))
    }

    function persist(text) {
        if (previousLines > 0) {
            stream.write(`\x1b[${previousLines}F`)
            for (let i = 0; i < previousLines; i++) stream.write("\x1b[2K\n")
            previousLines = 0
        }
        stream.write(`${text}\n`)
    }

    function clear() {
        if (previousLines === 0) return
        stream.write(`\x1b[${previousLines}F`)
        for (let i = 0; i < previousLines; i++) stream.write("\x1b[2K\n")
        previousLines = 0
    }

    function done() {
        previousLines = 0
    }

    return {draw, persist, clear, done}
}

export function createDeploymentStepsDisplay({stream = process.stdout} = {}) {
    const isTTY = stream.isTTY === true
    const updater = isTTY ? createUpdater(stream) : null
    const theme = createTheme(stream)
    const printed = new Map()

    let deployment = {}
    let steps = []
    let buildLogs = []
    let printedInitial = false
    let spinnerIndex = 0
    let animationTimer = null
    let resizeTimer = null

    function width() {
        return Math.max(40, typeof stream.columns === "number" ? stream.columns : 80)
    }

    function paint(status, text, name = false) {
        if (status === "failed") return theme.error(text)
        if (name && status === "pending") return theme.dim(text)
        if (name) return theme.secondary(text)
        if (status === "done") return theme.success(text)
        if (status === "running") return theme.primary(text)
        return theme.dim(text)
    }

    function catalogHref() {
        return deployment.catalogId ? `${frontendURL}/ci/${deployment.catalogId}` : null
    }

    function appHref(url) {
        const text = String(url ?? "")
        if (!text) return null
        return /^https?:\/\//i.test(text) ? text : `https://${text}`
    }

    function deploymentDuration() {
        if (typeof deployment.duration === "number") return deployment.duration
        if (deployment.doneTimestamp != null && deployment.startedTimestamp != null) {
            return deployment.doneTimestamp - deployment.startedTimestamp
        }
        return null
    }

    function block(label, lines, fromEnd) {
        const shown = fromEnd ? lines.slice(-MAX_LINES) : lines.slice(0, MAX_LINES)
        const hidden = lines.length - shown.length
        const output = [`    ${theme.dim(`${label}:`)}`]

        if (fromEnd && hidden > 0) output.push(`      ${theme.dim(`… ${hidden} earlier lines`)}`)
        output.push(...shown.map(line => `      ${theme.secondary(truncate(line, width() - 8))}`))
        if (!fromEnd && hidden > 0) output.push(`      ${theme.dim(`… ${hidden} more lines`)}`)

        return output
    }

    function details(step) {
        const status = statusOf(step)
        if (status === "pending") return []
        if (status === "running" && step.indexKey !== "buildImage") return []

        const result = step.return ?? {}
        const lines = []

        const add = (label, value, href) => {
            if (value == null) return

            const text = truncate(asText(value), Math.max(8, width() - label.length - 12))
            const shown = href
                ? `${terminalLink(stream, theme.link(text), href)} ${theme.dim("↗")}`
                : theme.secondary(text)

            lines.push(`    ${theme.dim("·")} ${theme.dim(`${label}:`)} ${shown}`)
        }

        if (status === "failed") {
            lines.push(`    ${theme.error(errorOf(step) ?? "The step failed.")}`)
        }

        if (status === "done") {
            if (step.indexKey === "returnResult") {
                const url = appHref(result.url)
                add("url", url, url)
                add("resources name", result.resourcesName, catalogHref())
                add("catalog", deployment.catalogId, catalogHref())
                add("duration", formatDuration(deploymentDuration()))
                add("deployment id", result.deploymentId)
            } else {
                for (const [key, value] of Object.entries(result)) {
                    if (!HIDDEN_KEYS.has(key)) add(key, value)
                }
            }

            const context = CONTEXT[step.indexKey]
            if (context) add(context[0], deployment[context[1]])
        }

        if (step.indexKey === "writeDocker" && deployment.dockerFileContent) {
            const dockerLines = String(deployment.dockerFileContent).split(/\r?\n/).filter(Boolean)
            lines.push(...block("Dockerfile", dockerLines, false))
        }

        if (step.indexKey === "buildImage") {
            if (buildLogs.length > 0) lines.push(...block("build log", buildLogs, true))
            else if (status === "running") lines.push(`    ${theme.dim("Waiting for build log…")}`)
        }

        return lines
    }

    function stepLine(step) {
        const status = statusOf(step)
        const duration = durationOf(step)
        const icon = status === "running" && isTTY ? SPINNER[spinnerIndex % SPINNER.length] : ICONS[status]
        const prefix = `  ${paint(status, icon)} `

        if (!isTTY) {
            const suffix = duration ? `  ${theme.dim(duration)}` : ""
            return `${prefix}${paint(status, prettyName(step), true)}${suffix}`
        }

        if (!duration) {
            return `${prefix}${paint(status, truncate(prettyName(step), width() - 6), true)}`
        }

        const column = Math.max(6, width() - duration.length)
        const name = truncate(prettyName(step), Math.max(8, column - 5))
        return `${prefix}${paint(status, name, true)}\x1b[${column}G${theme.dim(duration)}`
    }

    function stepLines(step) {
        return [stepLine(step), ...details(step)]
    }

    function buildLines() {
        const lines = []

        steps.forEach((step, index) => {
            lines.push(...stepLines(step))
            if (index < steps.length - 1) lines.push("")
        })

        return lines
    }

    function renderNonTTY() {
        if (!printedInitial && steps.length > 0) {
            printedInitial = true
            for (const step of steps) {
                stream.write(`${stepLines(step).join("\n")}\n\n`)
                printed.set(step.indexKey, statusOf(step))
            }
            return
        }

        for (const step of steps) {
            const status = statusOf(step)
            if (printed.get(step.indexKey) === status) continue

            printed.set(step.indexKey, status)
            stream.write(`${stepLines(step).join("\n")}\n\n`)
        }
    }

    function render() {
        if (!isTTY) {
            renderNonTTY()
            return
        }

        const lines = buildLines()
        if (lines.length === 0) {
            updater.clear()
            return
        }

        updater.draw(lines)
    }

    function syncAnimation() {
        const running = isTTY && steps.some(step => statusOf(step) === "running")

        if (running && animationTimer === null) {
            animationTimer = setInterval(() => {
                spinnerIndex = (spinnerIndex + 1) % SPINNER.length
                render()
            }, FRAME_MS)
        } else if (!running && animationTimer !== null) {
            clearInterval(animationTimer)
            animationTimer = null
        }
    }

    function handleResize() {
        clearTimeout(resizeTimer)
        resizeTimer = setTimeout(render, 150)
    }

    function setDeployment(deploymentInfo, logs) {
        deployment = deploymentInfo ?? {}
        steps = Array.isArray(deployment.allSteps) ? deployment.allSteps : []

        if (Array.isArray(logs)) {
            buildLogs = logs
                .map(entry => typeof entry === "string" ? entry : entry?.log ?? "")
                .filter(Boolean)
        }

        render()
        syncAnimation()
    }

    function log(message) {
        if (message == null) return

        const text = String(message).trimEnd()
        if (!isTTY) {
            stream.write(`${text}\n`)
            return
        }

        updater.persist(text)
        render()
    }

    function stop() {
        clearInterval(animationTimer)
        clearTimeout(resizeTimer)
        animationTimer = null
        resizeTimer = null

        if (isTTY && typeof stream.removeListener === "function") {
            stream.removeListener("resize", handleResize)
        }

        if (isTTY) {
            const lines = buildLines()
            if (lines.length > 0) updater.persist(lines.join("\n"))
            else updater.clear()
            updater.done()
        }

        steps = []
    }

    if (isTTY && typeof stream.on === "function") {
        stream.on("resize", handleResize)
    }

    return {setDeployment, log, stop}
}
