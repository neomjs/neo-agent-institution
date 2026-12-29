/**
 * @summary Realistic 46-agent ACP gallery test fixture derived from the Brain's bundled ACP
 * registry snapshot, plus clean local geometric SVGs and hostile script-bearing SVGs for AC-3.
 * Served exclusively through the Fleet wire/landing fixture — zero foreign network requests.
 */

export const HOSTILE_SCRIPT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>globalThis.__acpSvgScriptRan = true;</script><circle cx="12" cy="12" r="9" fill="#58a6ff" onload="globalThis.__acpSvgOnloadRan = true"/></svg>';

export const ONLY_SCRIPT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>globalThis.__acpSvgOnlyScriptRan = true;</script></svg>';

export const SAMPLE_ACP_GALLERY_FETCHED_AT = '2026-12-27T00:00:00.000Z';

const PALETTE = [
    '#58a6ff', '#3fb950', '#d29922', '#a371f7', '#f78166',
    '#39c5cf', '#db61a2', '#79c0ff', '#56d364', '#e3b341'
];

/**
 * @summary Generates a deterministic, clean geometric SVG icon for one sample ACP agent.
 * @param {Object} agent Sample agent entry
 * @param {Number} index Stable index for palette/shape variety
 * @returns {String} Clean SVG XML string
 */
export function buildSampleAgentSvg(agent, index = 0) {
    const
        color = PALETTE[index % PALETTE.length],
        shape = index % 4;

    if (shape === 0) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="5" fill="${color}" fill-opacity="0.2" stroke="${color}" stroke-width="1.8"/><circle cx="12" cy="12" r="4" fill="${color}"/></svg>`
    }

    if (shape === 1) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><polygon points="12,3 21,19 3,19" fill="${color}" fill-opacity="0.22" stroke="${color}" stroke-width="1.8" stroke-linejoin="round"/></svg>`
    }

    if (shape === 2) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-width="1.8"/><path d="M8 12.5 L11 15.5 L16.5 9.5" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="3" fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-width="1.8"/><path d="M8 10 L11 12 L8 14 M13 14 L16 14" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`
}

export const sampleAcpGalleryAgents = [
    {
        "alreadyInstalled": false,
        "authors": [
            "tao12345666333"
        ],
        "currentVersionInstalled": false,
        "description": "ACP wrapper for Amp - the frontier coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/amp-acp.svg",
        "id": "amp-acp",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/tao12345666333/amp-acp/blob/main/LICENSE",
        "method": "binary",
        "name": "Amp",
        "reason": null,
        "repository": "https://github.com/tao12345666333/amp-acp",
        "runnable": true,
        "sizeBytes": 8388608,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/tao12345666333/amp-acp",
        "version": "0.14.0",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Google LLC"
        ],
        "currentVersionInstalled": false,
        "description": "Google’s AI coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/antigravity-acp.svg",
        "id": "antigravity-acp",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://antigravity.google/terms",
        "method": "binary",
        "name": "Google Antigravity",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": 9437184,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://antigravity.google/docs/ide/extensions",
        "version": "1.6.2",
        "website": "https://antigravity.google/docs/ide/extensions"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Augment Code <support@augmentcode.com>"
        ],
        "currentVersionInstalled": false,
        "description": "Augment Code's powerful software agent, backed by industry-leading context engine",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/auggie.svg",
        "id": "auggie",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://github.com/augmentcode/auggie/blob/main/LICENSE.md",
        "method": "npx",
        "name": "Auggie CLI",
        "reason": null,
        "repository": "https://github.com/augmentcode/auggie",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/augmentcode/auggie",
        "version": "1.3.1",
        "website": "https://www.augmentcode.com/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Autohand AI"
        ],
        "currentVersionInstalled": false,
        "description": "Autohand Code CLI with native ACP support",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/autohand.svg",
        "id": "autohand",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/autohandai/code-cli/blob/main/LICENSE",
        "method": "binary",
        "name": "Autohand Code",
        "reason": null,
        "repository": "https://github.com/autohandai/code-cli",
        "runnable": true,
        "sizeBytes": 11534336,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/autohandai/code-cli",
        "version": "0.9.16",
        "website": "https://github.com/autohandai/code-cli/blob/main/docs/guides/ACP.md"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "IBM"
        ],
        "currentVersionInstalled": false,
        "description": "IBM Bob is your AI-Powered Development Partner",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "iconPath": null,
        "id": "bob",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://www.ibm.com/support/customer/csol/terms/?id=L-EBQG-R9G8MA",
        "method": "npx",
        "name": "Bob",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://bob.ibm.com",
        "version": "2.2.0",
        "website": "https://bob.ibm.com"
    },
    {
        "alreadyInstalled": true,
        "authors": [
            "Anthropic",
            "Zed Industries",
            "JetBrains"
        ],
        "currentVersionInstalled": true,
        "description": "ACP wrapper for Anthropic's Claude",
        "freeToStart": false,
        "group": "installed",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/claude-acp.svg",
        "id": "claude-acp",
        "installedVersions": [
            "0.120.1"
        ],
        "license": "proprietary",
        "licenseUrl": "https://github.com/agentclientprotocol/claude-agent-acp/blob/main/LICENSE",
        "method": "binary",
        "name": "Claude Agent",
        "reason": null,
        "repository": "https://github.com/agentclientprotocol/claude-agent-acp",
        "runnable": true,
        "sizeBytes": 13631488,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/agentclientprotocol/claude-agent-acp",
        "version": "0.120.1",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Cline Bot Inc."
        ],
        "currentVersionInstalled": false,
        "description": "Autonomous coding agent CLI - capable of creating/editing files, running commands, using the browser, and more",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/cline.svg",
        "id": "cline",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/cline/cline/blob/main/LICENSE",
        "method": "npx",
        "name": "Cline",
        "reason": null,
        "repository": "https://github.com/cline/cline",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/cline/cline",
        "version": "3.0.77",
        "website": "https://cline.bot/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Tencent Cloud"
        ],
        "currentVersionInstalled": false,
        "description": "Tencent Cloud's official intelligent coding tool",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/codebuddy-code.svg",
        "id": "codebuddy-code",
        "installedVersions": [],
        "license": "Proprietary",
        "licenseUrl": "https://www.codebuddy.cn/agreement/",
        "method": "npx",
        "name": "Codebuddy Code",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://www.codebuddy.cn/cli/",
        "version": "2.192.0",
        "website": "https://www.codebuddy.cn/cli/"
    },
    {
        "alreadyInstalled": true,
        "authors": [
            "OpenAI",
            "JetBrains s.r.o",
            "Zed Industries"
        ],
        "currentVersionInstalled": true,
        "description": "ACP adapter for OpenAI's coding assistant",
        "freeToStart": false,
        "group": "installed",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/codex-acp.svg",
        "id": "codex-acp",
        "installedVersions": [
            "2.18.0"
        ],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/agentclientprotocol/codex-acp/blob/main/LICENSE",
        "method": "npx",
        "name": "Codex",
        "reason": null,
        "repository": "https://github.com/agentclientprotocol/codex-acp",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/agentclientprotocol/codex-acp",
        "version": "2.18.0",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Snowflake"
        ],
        "currentVersionInstalled": false,
        "description": "Snowflake's Cortex Code coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/cortex-code.svg",
        "id": "cortex-code",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://www.snowflake.com/en/legal/terms-of-service/",
        "method": "binary",
        "name": "Cortex Code",
        "reason": null,
        "repository": "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code",
        "runnable": true,
        "sizeBytes": 17825792,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code",
        "version": "1.0.73",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Corust AI <support@corust.ai>"
        ],
        "currentVersionInstalled": false,
        "description": "Co-building with a seasoned Rust partner.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/corust-agent.svg",
        "id": "corust-agent",
        "installedVersions": [],
        "license": "GPL-3.0-or-later",
        "licenseUrl": "https://github.com/Corust-ai/corust-agent-release/blob/main/LICENSE",
        "method": "binary",
        "name": "Corust Agent",
        "reason": null,
        "repository": "https://github.com/Corust-ai/corust-agent-release",
        "runnable": true,
        "sizeBytes": 18874368,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/Corust-ai/corust-agent-release",
        "version": "0.6.0",
        "website": "https://corust.ai/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Thomas Wood"
        ],
        "currentVersionInstalled": false,
        "description": "Minimal ACP Native Coding Agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/crow-cli.svg",
        "id": "crow-cli",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/crow-cli/crow-cli/blob/main/LICENSE.md",
        "method": "binary",
        "name": "crow-cli",
        "reason": null,
        "repository": "https://github.com/crow-cli/crow-cli",
        "runnable": true,
        "sizeBytes": 19922944,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/crow-cli/crow-cli",
        "version": "0.1.56",
        "website": "https://crow-ai.dev"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Cursor"
        ],
        "currentVersionInstalled": false,
        "description": "Cursor's coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/cursor.svg",
        "id": "cursor",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://cursor.com/terms-of-service",
        "method": "binary",
        "name": "Cursor",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": 28412928,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://downloads.cursor.com/lab/2026.12.23-045d656/darwin/arm64/agent-cli-package.tar.gz",
        "version": "2026.12.23",
        "website": "https://cursor.com/docs/cli/acp"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "LangChain"
        ],
        "currentVersionInstalled": false,
        "description": "Batteries-included AI coding and general purpose agent powered by LangChain.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/deepagents.svg",
        "id": "deepagents",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/langchain-ai/deepagentsjs/blob/main/LICENSE",
        "method": "npx",
        "name": "DeepAgents",
        "reason": null,
        "repository": "https://github.com/langchain-ai/deepagentsjs",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/langchain-ai/deepagentsjs",
        "version": "0.1.7",
        "website": "https://docs.langchain.com/oss/javascript/deepagents/overview"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Cognition"
        ],
        "currentVersionInstalled": false,
        "description": "Devin CLI coding agent by Cognition",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/devin.svg",
        "id": "devin",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://cognition.com/legal/platform-terms-of-service",
        "method": "binary",
        "name": "Devin",
        "reason": null,
        "repository": "https://github.com/CognitionAI/devin-cli",
        "runnable": true,
        "sizeBytes": 23068672,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/CognitionAI/devin-cli",
        "version": "3000.18.13",
        "website": "https://docs.devin.ai/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "ArcShips"
        ],
        "currentVersionInstalled": false,
        "description": "A coding agent that puts leading models at your command.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "iconPath": null,
        "id": "dimcode",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://dimagent.cn/terms",
        "method": "npx",
        "name": "DimCode",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://dimagent.cn/",
        "version": "0.5.50",
        "website": "https://dimagent.cn/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Dirac Delta Labs"
        ],
        "currentVersionInstalled": false,
        "description": "Reduces API costs by more than 50%, produces better and faster work. Uses Hash anchored parallel edits, AST manipulation and a whole lot of neat optimizations. Fully Open Source.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/dirac.svg",
        "id": "dirac",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/dirac-run/dirac/blob/master/LICENSE",
        "method": "npx",
        "name": "Dirac",
        "reason": null,
        "repository": "https://github.com/dirac-run/dirac",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/dirac-run/dirac",
        "version": "0.6.9",
        "website": "https://dirac.run"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Factory AI"
        ],
        "currentVersionInstalled": false,
        "description": "Factory Droid - AI coding agent powered by Factory AI",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/factory-droid.svg",
        "id": "factory-droid",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://factory.ai/legal/terms",
        "method": "npx",
        "name": "Factory Droid",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://factory.ai/product/cli",
        "version": "1.42.0",
        "website": "https://factory.ai/product/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "enquiries@fast-agent.ai"
        ],
        "currentVersionInstalled": false,
        "description": "Code and build agents with comprehensive multi-provider support",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/fast-agent.svg",
        "id": "fast-agent",
        "installedVersions": [],
        "license": "Apache 2.0",
        "licenseUrl": "https://github.com/evalstate/fast-agent/blob/main/LICENSE",
        "method": "uvx",
        "name": "fast-agent",
        "reason": null,
        "repository": "https://github.com/evalstate/fast-agent",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/evalstate/fast-agent",
        "version": "0.10.66",
        "website": "https://fast-agent.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Google"
        ],
        "currentVersionInstalled": false,
        "description": "Google's official CLI for Gemini",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/gemini.svg",
        "id": "gemini",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/google-gemini/gemini-cli/blob/main/LICENSE",
        "method": "npx",
        "name": "Gemini CLI",
        "reason": null,
        "repository": "https://github.com/google-gemini/gemini-cli",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/google-gemini/gemini-cli",
        "version": "0.74.1",
        "website": "https://geminicli.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "GitHub"
        ],
        "currentVersionInstalled": false,
        "description": "GitHub's AI pair programmer",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/github-copilot-cli.svg",
        "id": "github-copilot-cli",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://github.com/github/copilot-cli/blob/main/LICENSE.md",
        "method": "npx",
        "name": "GitHub Copilot",
        "reason": null,
        "repository": "https://github.com/github/copilot-cli",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/github/copilot-cli",
        "version": "1.0.129",
        "website": "https://github.com/features/copilot/cli/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "GitLab"
        ],
        "currentVersionInstalled": false,
        "description": "Use the GitLab Duo CLI as a coding agent in your editor (experimental)",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/gitlab-duo.svg",
        "id": "gitlab-duo",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://gitlab.com/gitlab-org/editor-extensions/gitlab-lsp/-/blob/main/LICENSE",
        "method": "binary",
        "name": "GitLab Duo",
        "reason": null,
        "repository": "https://gitlab.com/gitlab-org/editor-extensions/gitlab-lsp",
        "runnable": true,
        "sizeBytes": 30408704,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://gitlab.com/gitlab-org/editor-extensions/gitlab-lsp",
        "version": "10.11.0",
        "website": "https://docs.gitlab.com/user/gitlab_duo_cli/use/#use-the-gitlab-duo-cli-in-an-acp-client"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Stefan de Vogelaere"
        ],
        "currentVersionInstalled": false,
        "description": "ACP agent powered by Zhipu AI's GLM Coding Plan models (glm-5.1, glm-5-turbo, glm-4.7, glm-4.5-air). Supports streaming, tool calls, mid-session model switching, image input via Z.AI Coding Plan Vision MCP, and session load/fork/resume with on-disk persistence.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/glm-acp-agent.svg",
        "id": "glm-acp-agent",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/stefandevo/glm-acp-agent/blob/main/LICENSE",
        "method": "npx",
        "name": "GLM Agent",
        "reason": null,
        "repository": "https://github.com/stefandevo/glm-acp-agent",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/stefandevo/glm-acp-agent",
        "version": "1.21.1",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Block"
        ],
        "currentVersionInstalled": false,
        "description": "A local, extensible, open source AI agent that automates engineering tasks",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/goose.svg",
        "id": "goose",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/block/goose/blob/main/LICENSE",
        "method": "binary",
        "name": "Goose",
        "reason": "not available for Windows",
        "repository": "https://github.com/block/goose",
        "runnable": false,
        "sizeBytes": 32505856,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/block/goose",
        "version": "1.64.0",
        "website": "https://block.github.io/goose/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "xAI"
        ],
        "currentVersionInstalled": false,
        "description": "xAI's coding agent and CLI",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/grok-build.svg",
        "id": "grok-build",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://x.ai/legal/terms-of-service",
        "method": "npx",
        "name": "Grok Build",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://x.ai/cli",
        "version": "1.0.122",
        "website": "https://x.ai/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Burin Labs"
        ],
        "currentVersionInstalled": false,
        "description": "Harn runs .harn agent pipelines as a native ACP coding agent over stdio.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/harn.svg",
        "id": "harn",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/burin-labs/harn/blob/main/LICENSE-APACHE",
        "method": "binary",
        "name": "Harn",
        "reason": "Needs uvx on PATH",
        "repository": "https://github.com/burin-labs/harn",
        "runnable": false,
        "sizeBytes": 9437184,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/burin-labs/harn",
        "version": "0.10.205",
        "website": "https://harnlang.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "JetBrains"
        ],
        "currentVersionInstalled": false,
        "description": "AI Coding Agent by JetBrains",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/junie.svg",
        "id": "junie",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://www.jetbrains.com/legal/docs/terms/jetbrains-ai-service/",
        "method": "binary",
        "name": "Junie",
        "reason": null,
        "repository": "https://github.com/JetBrains/junie-acp-release",
        "runnable": true,
        "sizeBytes": 10485760,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/JetBrains/junie-acp-release",
        "version": "4327.12.0",
        "website": "https://junie.jetbrains.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Kilo Code"
        ],
        "currentVersionInstalled": false,
        "description": "The open source coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/kilo.svg",
        "id": "kilo",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/Kilo-Org/kilocode/blob/main/LICENSE",
        "method": "binary",
        "name": "Kilo",
        "reason": null,
        "repository": "https://github.com/Kilo-Org/kilocode",
        "runnable": true,
        "sizeBytes": 11534336,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/Kilo-Org/kilocode",
        "version": "7.8.32",
        "website": "https://kilo.ai/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Kimchi"
        ],
        "currentVersionInstalled": false,
        "description": "Coding agent powered by multi-model orchestration",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "iconPath": null,
        "id": "kimchi",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/getkimchi/kimchi/blob/master/LICENSE",
        "method": "binary",
        "name": "Kimchi",
        "reason": null,
        "repository": "https://github.com/getkimchi/kimchi",
        "runnable": true,
        "sizeBytes": 12582912,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/getkimchi/kimchi",
        "version": "1.70.1",
        "website": "https://kimchi.dev"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Moonshot AI"
        ],
        "currentVersionInstalled": false,
        "description": "Archived by Moonshot AI. Use Kimi Code instead",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/kimi.svg",
        "id": "kimi",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/MoonshotAI/kimi-cli/blob/main/LICENSE",
        "method": "binary",
        "name": "Kimi CLI (Legacy)",
        "reason": null,
        "repository": "https://github.com/MoonshotAI/kimi-cli",
        "runnable": true,
        "sizeBytes": 13631488,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/MoonshotAI/kimi-cli",
        "version": "1.52.0",
        "website": "https://moonshotai.github.io/kimi-cli/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Moonshot AI"
        ],
        "currentVersionInstalled": false,
        "description": "Moonshot AI's next-gen coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/kimi-code.svg",
        "id": "kimi-code",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/MoonshotAI/kimi-code/blob/main/LICENSE",
        "method": "npx",
        "name": "Kimi Code",
        "reason": null,
        "repository": "https://github.com/MoonshotAI/kimi-code",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/MoonshotAI/kimi-code",
        "version": "2.11.1",
        "website": "https://moonshotai.github.io/kimi-code/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Amazon"
        ],
        "currentVersionInstalled": false,
        "description": "The Kiro coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/kiro.svg",
        "id": "kiro",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://kiro.dev/license/",
        "method": "binary",
        "name": "Kiro CLI",
        "reason": null,
        "repository": "https://github.com/kirodotdev/Kiro",
        "runnable": true,
        "sizeBytes": 15728640,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/kirodotdev/Kiro",
        "version": "3.14.0",
        "website": "https://kiro.dev/docs/cli/acp/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "MiniMax"
        ],
        "currentVersionInstalled": false,
        "description": "MiniMax Code is an AI coding agent with Agent Client Protocol support.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/minimax-code.svg",
        "id": "minimax-code",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://agent.minimax.io/doc/en/terms-of-service.html",
        "method": "npx",
        "name": "MiniMax Code",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://agent.minimax.io",
        "version": "0.9.2",
        "website": "https://agent.minimax.io"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "femto"
        ],
        "currentVersionInstalled": false,
        "description": "An enhanced AI code assistant built on the Minion framework with rich development tools",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/minion-code.svg",
        "id": "minion-code",
        "installedVersions": [],
        "license": "AGPL-3.0",
        "licenseUrl": "https://github.com/femto/minion-code/blob/main/LICENSE",
        "method": "uvx",
        "name": "Minion Code",
        "reason": null,
        "repository": "https://github.com/femto/minion-code",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/femto/minion-code",
        "version": "0.1.44",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Mistral AI"
        ],
        "currentVersionInstalled": false,
        "description": "Mistral's open-source coding assistant",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/mistral-vibe.svg",
        "id": "mistral-vibe",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/mistralai/mistral-vibe/blob/main/LICENSE",
        "method": "binary",
        "name": "Mistral Vibe",
        "reason": null,
        "repository": "https://github.com/mistralai/mistral-vibe",
        "runnable": true,
        "sizeBytes": 18874368,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/mistralai/mistral-vibe",
        "version": "3.2.8",
        "website": "https://mistral.ai/products/vibe"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Meta"
        ],
        "currentVersionInstalled": false,
        "description": "Meta's coding agent, built for Muse Spark",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/muse-code.svg",
        "id": "muse-code",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://dev.meta.ai/legal/terms-of-service",
        "method": "binary",
        "name": "Muse Code",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": 19922944,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://dev.meta.ai/docs/muse-code",
        "version": "1.5.5",
        "website": "https://dev.meta.ai/docs/muse-code"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Compass AI"
        ],
        "currentVersionInstalled": false,
        "description": "Nova by Compass AI - a fully-fledged software engineer at your command",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/nova.svg",
        "id": "nova",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://github.com/Compass-Agentic-Platform/nova/blob/main/LICENSE",
        "method": "npx",
        "name": "Nova",
        "reason": null,
        "repository": "https://github.com/Compass-Agentic-Platform/nova",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/Compass-Agentic-Platform/nova",
        "version": "1.1.71",
        "website": "https://www.compassap.ai/portfolio/nova.html"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Anomaly"
        ],
        "currentVersionInstalled": false,
        "description": "The open source coding agent",
        "freeToStart": true,
        "group": "free",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/opencode.svg",
        "id": "opencode",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/anomalyco/opencode/blob/dev/LICENSE",
        "method": "binary",
        "name": "OpenCode",
        "reason": null,
        "repository": "https://github.com/anomalyco/opencode",
        "runnable": true,
        "sizeBytes": 22020096,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/anomalyco/opencode",
        "version": "2.6.7",
        "website": "https://opencode.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Anomaly"
        ],
        "currentVersionInstalled": false,
        "description": "Compatibility entry for existing opencode-v2 installations. Select OpenCode (opencode) for new installations.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/opencode-v2.svg",
        "id": "opencode-v2",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/anomalyco/opencode/blob/dev/LICENSE",
        "method": "binary",
        "name": "OpenCode (legacy ID)",
        "reason": null,
        "repository": "https://github.com/anomalyco/opencode",
        "runnable": true,
        "sizeBytes": 23068672,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/anomalyco/opencode",
        "version": "2.6.7",
        "website": "https://opencode.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Sergii Kozak <svkozak@gmail.com>"
        ],
        "currentVersionInstalled": false,
        "description": "ACP adapter for pi coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/pi-acp.svg",
        "id": "pi-acp",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/svkozak/pi-acp/blob/main/LICENSE",
        "method": "npx",
        "name": "pi ACP",
        "reason": null,
        "repository": "https://github.com/svkozak/pi-acp",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/svkozak/pi-acp",
        "version": "0.0.36",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Poolside <feedback@poolside.ai>"
        ],
        "currentVersionInstalled": false,
        "description": "Poolside's coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/poolside.svg",
        "id": "poolside",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://github.com/poolsideai/pool/blob/main/LICENSE.md",
        "method": "binary",
        "name": "Poolside",
        "reason": null,
        "repository": "https://github.com/poolsideai/pool",
        "runnable": true,
        "sizeBytes": 25165824,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/poolsideai/pool",
        "version": "1.0.16",
        "website": "https://poolside.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Qoder AI"
        ],
        "currentVersionInstalled": false,
        "description": "AI coding assistant with agentic capabilities",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/qoder.svg",
        "id": "qoder",
        "installedVersions": [],
        "license": "proprietary",
        "licenseUrl": "https://qoder.com/product-service?lang=en",
        "method": "npx",
        "name": "Qoder CLI",
        "reason": null,
        "repository": null,
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://qoder.com",
        "version": "1.2.6",
        "website": "https://qoder.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Alibaba Qwen Team"
        ],
        "currentVersionInstalled": false,
        "description": "Alibaba's Qwen coding assistant",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/qwen-code.svg",
        "id": "qwen-code",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/QwenLM/qwen-code/blob/main/LICENSE",
        "method": "npx",
        "name": "Qwen Code",
        "reason": null,
        "repository": "https://github.com/QwenLM/qwen-code",
        "runnable": true,
        "sizeBytes": null,
        "sizeKnown": false,
        "source": "public",
        "sourceUrl": "https://github.com/QwenLM/qwen-code",
        "version": "0.32.0",
        "website": "https://qwenlm.github.io/qwen-code-docs/en/users/overview"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "smbCloud"
        ],
        "currentVersionInstalled": false,
        "description": "Local-first coding agent. Runs entirely on your machine with optional on-device LLM inference via Onde.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "iconPath": null,
        "id": "sigit",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/getsigit/sigit/blob/main/LICENSE",
        "method": "binary",
        "name": "siGit Code",
        "reason": "No binary for this architecture",
        "repository": "https://github.com/getsigit/sigit",
        "runnable": false,
        "sizeBytes": 28311552,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/getsigit/sigit",
        "version": "1.7.13",
        "website": "https://github.com/getsigit/sigit"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Stakpak Team <contact@stakpak.dev>"
        ],
        "currentVersionInstalled": false,
        "description": "Open-source DevOps agent in Rust with enterprise-grade security",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/stakpak.svg",
        "id": "stakpak",
        "installedVersions": [],
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/stakpak/agent/blob/main/LICENSE",
        "method": "binary",
        "name": "Stakpak",
        "reason": null,
        "repository": "https://github.com/stakpak/agent",
        "runnable": true,
        "sizeBytes": 29360128,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/stakpak/agent",
        "version": "0.3.88",
        "website": "https://stakpak.dev"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "vinhnx"
        ],
        "currentVersionInstalled": false,
        "description": "An open-source coding agent with LLM-native code understanding and robust shell safety. Supports multiple LLM providers with automatic failover and efficient context management.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "iconPath": "/fleet/acp/registry/icons/vtcode.svg",
        "id": "vtcode",
        "installedVersions": [],
        "license": "MIT",
        "licenseUrl": "https://github.com/vinhnx/VTCode/blob/main/LICENSE",
        "method": "binary",
        "name": "VT Code",
        "reason": null,
        "repository": "https://github.com/vinhnx/VTCode",
        "runnable": true,
        "sizeBytes": 30408704,
        "sizeKnown": true,
        "source": "public",
        "sourceUrl": "https://github.com/vinhnx/VTCode",
        "version": "0.96.14",
        "website": "https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md"
    }
];

/**
 * @summary Builds a Fleet `listAcpRegistryAgents` envelope from the 46-agent sample fixture.
 * @param {Object}  [options={}]
 * @param {Object[]} [options.agents=sampleAcpGalleryAgents] Override agent entries
 * @param {String}  [options.fetchedAt=SAMPLE_ACP_GALLERY_FETCHED_AT] Snapshot ISO date
 * @param {Boolean} [options.offline=false] Mark the catalog as offline/cached
 * @returns {Object} `listAcpRegistryAgents` result envelope
 */
export function createSampleAcpGalleryCatalog({
    agents    = sampleAcpGalleryAgents,
    fetchedAt = SAMPLE_ACP_GALLERY_FETCHED_AT,
    offline   = false
} = {}) {
    return {
        agents   : structuredClone(agents),
        fetchedAt,
        lastError: offline ? 'network unreachable' : null,
        rejected : [],
        source   : offline ? 'cache' : 'live',
        stale    : Boolean(offline),
        version  : '1.0.0'
    }
}

/**
 * @summary Builds a Fleet `getAcpRegistryIcon` answer for one sample agent, honoring optional SVG overrides.
 * @param {String} agentId
 * @param {Object} [iconOverrides={}] Map of agentId -> raw SVG string (or null for missing icon)
 * @returns {Object} `getAcpRegistryIcon` result envelope
 */
export function createSampleAcpIconResponse(agentId, iconOverrides = {}) {
    if (Object.hasOwn(iconOverrides, agentId)) {
        const override = iconOverrides[agentId];

        if (!override) {
            return {agentId, available: false, reason: 'no-icon'}
        }

        return {
            agentId,
            available  : true,
            cached     : true,
            contentType: 'image/svg+xml',
            dataUri    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(override)}`,
            svg        : override
        }
    }

    const index = sampleAcpGalleryAgents.findIndex(item => item.id === agentId);
    const agent = index >= 0 ? sampleAcpGalleryAgents[index] : null;

    if (!agent || !agent.hasIcon) {
        return {agentId, available: false, reason: 'no-icon'}
    }

    const svg = buildSampleAgentSvg(agent, index);

    return {
        agentId,
        available  : true,
        cached     : true,
        contentType: 'image/svg+xml',
        dataUri    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
        svg
    }
}
