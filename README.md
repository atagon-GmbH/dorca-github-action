# Deploy to Dorca Cloud

This action deploys one resource to Dorca Cloud with
[`dorca-js-sdk`](https://www.npmjs.com/package/dorca-js-sdk). If the deploy
fails, the job fails too.

Full guide: [Deploy with the GitHub Action](https://dorca.dev/docs/guides/github-action/).

Create an API token in the dashboard and save it as a repository secret named
`DORCA_TOKEN`.

## Use a template file

The file must contain exactly one resource:

```yaml
# template.yaml
Resources:
  web:
    type: nodejs:20
    source: ./
    startFile: index.js
    httpPort: 3000
```

```yaml
- name: Deploy to Dorca Cloud
  uses: atagon-GmbH/dorca-github-action@master
  with:
    token: ${{ secrets.DORCA_TOKEN }}
    template: template.yaml
```

## Put the resource in the workflow

Set `name` to skip the file and define the resource with the action inputs:

```yaml
- name: Deploy to Dorca Cloud
  uses: atagon-GmbH/dorca-github-action@master
  with:
    token: ${{ secrets.DORCA_TOKEN }}
    name: web
    type: nodejs:20
    source: ./
    startFile: index.js
    httpPort: 3000
```

All inputs other than `token`, `template`, `working-directory`, and `name` are
passed to the SDK as resource fields.

GitHub passes inputs as strings, so quote lists and maps:

```yaml
    exposedPorts: "[80, 443]"
    healthCheck: "{path: /health, retries: 3}"
```

Numbers and booleans can stay unquoted, like `httpPort: 3000` or
`bypassCache: true`. The action parses each value as YAML.

## Inputs

| Input               | Required | Default         | Description                                                              |
| ------------------- | -------- | --------------- | ------------------------------------------------------------------------ |
| `token`             | yes      |                 | Dorca Cloud API token.                                                   |
| `template`          | no       | `template.yaml` | Template file with one resource, relative to `working-directory`. Ignored when `name` is set. |
| `working-directory` | no       | `.`             | Directory with the template and the source code.                         |
| `name`              | no       |                 | Resource name. Turns on the inline inputs.                                |
| `type`              | no       |                 | Resource type, for example `nodejs:20`.                                   |
| `source`            | no       |                 | Source path, relative to `working-directory`.                            |
| `startFile`         | no       |                 | Application entry point.                                                 |
| `httpPort`          | no       |                 | Port the application listens on.                                         |
| `region`            | no       |                 | Deployment region.                                                       |
| `size`              | no       |                 | Application size.                                                        |

Other fields such as `volumes`, `variables`, or `buildScript` work too. GitHub
will warn that they are not declared in `action.yml`, but they are still
passed to the SDK.

## Examples

The workflows in `examples/` deploy from `main`, so change the branch names to
match your repository. Pin `@master` to a commit SHA if you want a fixed
action version.

| Workflow                                                            | Scenario                            |
| ------------------------------------------------------------------- | ----------------------------------- |
| [`deploy-on-push.yml`](examples/deploy-on-push.yml)                  | Push to `main`                      |
| [`deploy-on-any-branch.yml`](examples/deploy-on-any-branch.yml)      | Every new commit on another branch  |
| [`preview-on-pull-request.yml`](examples/preview-on-pull-request.yml) | Preview deployment for a pull request |
| [`deploy-after-merge.yml`](examples/deploy-after-merge.yml)          | After a pull request is merged      |
| [`deploy-on-tag.yml`](examples/deploy-on-tag.yml)                    | Version tag                         |
| [`deploy-manual.yml`](examples/deploy-manual.yml)                    | Manual deploy with inputs           |
| [`deploy-selected-commit.yml`](examples/deploy-selected-commit.yml)  | Deploy a selected commit            |
| [`deploy-static-site.yml`](examples/deploy-static-site.yml)          | Static site                         |
| [`deploy-monorepo.yml`](examples/deploy-monorepo.yml)                | Monorepo app with a path filter     |
| [`deploy-staging-then-production.yml`](examples/deploy-staging-then-production.yml) | Staging, then production with an approval |
| [`deploy-scheduled.yml`](examples/deploy-scheduled.yml)              | Nightly or scheduled redeploy       |

## Preview deployments

Each pull request deploys a resource named `<PREVIEW_NAME>-pr-<number>`. The
default name is `web-pr-<number>`. To use another prefix, set a repository
variable called `PREVIEW_NAME`; there is no need to edit the workflow.

Pull requests from forks do not get `DORCA_TOKEN`, so the preview workflow only
runs for branches in the same repository. The action also does not delete
preview resources, so remove them in the dashboard when a pull request closes.

## Local testing

```bash
cd ciTools/githubAction
npm install --no-save "dorca-js-sdk@latest" "js-yaml@^4.1.0"
cd ../..

# template file
DORCA_TOKEN=... node ciTools/githubAction/deploy.js template.yaml

# inline inputs
DORCA_TOKEN=... DORCA_INPUTS='{"name":"web","type":"nodejs:20","source":"./","startFile":"index.js","httpPort":"3000"}' \
  node ciTools/githubAction/deploy.js
```
