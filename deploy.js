#!/usr/bin/env node

/*
 * Copyright (c) 2026.  atagon GmbH.  All rights reserved.
 *
 * This file is part of the atagon codebase and may not be copied,
 *  distributed, or modified without explicit written permission from
 * atagon GmbH. https://www.atagon.com
 */


import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import process from "node:process";
import {JSON_SCHEMA, load} from "js-yaml";
import Cloud, {frontendURL} from "dorca-js-sdk";
import {createDeploymentStepsDisplay} from "./deploymentStepsDisplay.js";

const NOT_RESOURCE_INPUTS = ["token", "template", "working-directory", "name"];
const POLL_INTERVAL_MS = 500;
const MAX_POLLS = 4800;

class ActionError extends Error {}

function fail(message) {
    throw new ActionError(message);
}

async function sleep(ms) {
    await new Promise(resolve => setTimeout(resolve, ms));
}

// Action inputs are strings. Parse them as YAML so that values such as
// httpPort: 3000, bypassCache: true or exposedPorts: "[80, 443]" keep the
// right type. Multi-line values, like build scripts, are left unchanged.
function parseValue(value) {
    if (typeof value !== "string" || value === "" || value.includes("\n")) {
        return value;
    }

    try {
        return load(value, {schema: JSON_SCHEMA}) ?? value;
    } catch {
        return value;
    }
}

function newDeploymentId() {
    return randomUUID().replaceAll("-", "").slice(0, 7);
}

// The SDK writes upload progress through its own logger. The CLI pipes those
// messages into the stage display, so the action does the same.
async function subscribeToSdkLog(onMessage) {
    try {
        const {default: Log} = await import("dorca-js-sdk/Helpers/Log.js");
        return Log.onChange(onMessage);
    } catch {
        return () => {};
    }
}

async function fetchBuildLogs(cloud, deploymentInfo) {
    if (!deploymentInfo?.buildId) return undefined;

    const logsResult = await cloud.use(deploymentInfo.buildId).getLogs();
    return logsResult?.success ? (logsResult.logs ?? []) : undefined;
}

// The SDK expands nested log markers (such as the Docker build) and returns
// only new entries. Print every entry with its depth until the deployment ends.
function streamDeploymentLog(cloud, deploymentId, display) {
    let headerPrinted = false;

    return cloud.use(deploymentId).onLogChange(({logs}) => {
        for (const entry of logs ?? []) {
            if (entry.subElement) continue;

            const text = String(entry.log ?? "").trimEnd();
            if (!text) continue;

            if (!headerPrinted) {
                headerPrinted = true;
                display.log(`\nDeployment log (${deploymentId}):`);
            }

            const indent = "  ".repeat(entry.depth ?? 0);
            display.log(`${indent}${entry.isError ? "✗ " : ""}${text}`);
        }
    });
}

async function pollDeployment(cloud, jobId, display, showLiveLog) {
    for (let i = 0; i < MAX_POLLS; i++) {
        await sleep(POLL_INTERVAL_MS);

        const status = await cloud.deployStatus(jobId);
        if (!status.success) return status;

        const deploymentInfo = status.deployment ?? status;
        if (deploymentInfo) {
            const buildLogs = await fetchBuildLogs(cloud, deploymentInfo);
            display.setDeployment(deploymentInfo, buildLogs);
            showLiveLog(deploymentInfo);
        }

        if (status.status === "done") return status.result;
    }

    return {success: false, error: `The deployment status polling timed out. (jobId: ${jobId})`};
}

async function deployResource(cloud, name, resource, display) {
    const deploymentId = newDeploymentId();
    let liveLogShown = false;
    let logStream = null;

    const showLiveLog = deployment => {
        if (liveLogShown || !deployment?.catalogId) return;
        liveLogShown = true;
        const url = `${frontendURL}/ci/${deployment.catalogId}`;
        display.log(`  live log  ${url}`);
    };

    try {
        const uploadResult = await cloud.uploadOrFetchCode(deploymentId, resource.source);
        if (!uploadResult.success) return uploadResult;

        const startResult = await cloud.deployUpload({
            ...resource,
            deploymentId,
            name,
            source: uploadResult.key
        });
        if (!startResult.success) return startResult;

        logStream = streamDeploymentLog(cloud, startResult.jobId, display);

        return await pollDeployment(cloud, startResult.jobId, display, showLiveLog);
    } finally {
        if (logStream) {
            try {
                await logStream.reFetch();
            } catch {
                // Ignore a failing final log fetch; the deployment result is already known.
            }
            logStream.unsubscribe();
        }

        display.stop();
    }
}

function printBuildSummary(name, result, duration) {
    const hasDuration = Number.isFinite(duration);

    console.error(`\n  ✗ ${name}`);
    console.error(`    ${hasDuration ? "├" : "└"} Build failed. See logs for details.`);

    if (hasDuration) {
        console.error(`    └ duration: ${duration}s`);
    }

    console.error("\n    Debug info:", result);

    if (result?.tip) {
        console.error(`\n    Tip: ${String(result.tip).trim()}`);
    }
}


async function main() {
    const inputs = JSON.parse(process.env.DORCA_INPUTS || "{}");
    const token = (inputs.token ?? process.env.DORCA_TOKEN ?? "").toString().trim();
    const cliTemplateFile = process.argv[2];
    const templateFile = cliTemplateFile || inputs.template || "template.yaml";
    const inlineName = (inputs.name ?? "").toString().trim();

    if (!token) {
        fail("The token input is missing.");
    }

    let name;
    let resource;

    if (inlineName && !cliTemplateFile) {
        // Resource fields come from the action inputs.
        name = inlineName;
        resource = {};

        for (const [key, value] of Object.entries(inputs)) {
            if (NOT_RESOURCE_INPUTS.includes(key)) {
                continue;
            }
            if (value === "" || value == null) {
                continue;
            }

            resource[key] = parseValue(value);
        }
    } else {
        // Resource fields come from the template file.
        let template;

        try {
            template = load(await readFile(templateFile, "utf8"), {schema: JSON_SCHEMA});
        } catch (error) {
            fail(`Could not load ${templateFile}: ${error?.message ?? error}`);
        }

        const resources = template?.Resources ?? {};
        const resourceNames = Object.keys(resources);

        if (resourceNames.length !== 1) {
            fail(`${templateFile} must contain exactly one resource (found ${resourceNames.length}).`);
        }

        name = resourceNames[0];
        resource = resources[name];
    }

    const cloud = Cloud(token);
    const display = createDeploymentStepsDisplay();
    let activeDisplay = display;
    const cancelLog = await subscribeToSdkLog(message => {
        if (activeDisplay) activeDisplay.log(message);
        else console.log(message);
    });

    const startedAt = Date.now();
    let result;

    try {
        result = await deployResource(cloud, name, resource, display);
    } finally {
        activeDisplay = null;
        cancelLog();
    }

    if (!result?.success || result?.buildDone === false) {
        printBuildSummary(name, result, Math.round((Date.now() - startedAt) / 1000));
        fail(`✗ ${name}: ${result?.error ?? "deployment failed"}`);
    }

    console.log(`✔ ${name} is live at ${result.url}`);
}

main().catch(error => {
    if (error instanceof ActionError) {
        console.error(error.message);
        process.exitCode = 1;
        return;
    }

    console.error(error?.stack ?? error);
    process.exitCode = 1;
});
