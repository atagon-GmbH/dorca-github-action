#!/usr/bin/env node

/*
 * Copyright (c) 2026.  atagon GmbH.  All rights reserved.
 *
 * This file is part of the atagon codebase and may not be copied,
 *  distributed, or modified without explicit written permission from
 * atagon GmbH. https://www.atagon.com
 */


import {readFile} from "node:fs/promises";
import process from "node:process";
import {JSON_SCHEMA, load} from "js-yaml";
import Cloud from "dorca-js-sdk";

const NOT_RESOURCE_INPUTS = ["token", "template", "working-directory", "name"];

function fail(message) {
    console.error(message);
    process.exit(1);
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

const result = await Cloud(token).deploy({name, ...resource});

if (!result?.success || result?.buildDone === false) {
    fail(`✗ ${name}: ${result?.error ?? "deployment failed"}`);
}


console.log(`✔ ${name} is live at ${result.url}`);
