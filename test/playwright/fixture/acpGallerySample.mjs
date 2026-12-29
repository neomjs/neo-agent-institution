/**
 * @summary Realistic 46-agent ACP gallery test fixture derived from the Brain's bundled ACP
 * registry snapshot, plus monochrome `currentColor` geometric SVGs and hostile script-bearing SVGs
 * for AC-3. List entries omit `sizeBytes`, `sizeKnown`, and `sourceUrl` so those fields arrive
 * exclusively through `inspectAcpRegistryAgent` (matching real Brain `GalleryService` shapes).
 * Served exclusively through the Fleet wire/landing fixture — zero foreign network requests.
 */

export const HOSTILE_SCRIPT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>globalThis.__acpSvgScriptRan = true;</script><circle cx="12" cy="12" r="9" fill="currentColor" onload="globalThis.__acpSvgOnloadRan = true"/></svg>';

export const ONLY_SCRIPT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>globalThis.__acpSvgOnlyScriptRan = true;</script></svg>';

export const SAMPLE_ACP_GALLERY_FETCHED_AT = '2026-12-27T00:00:00.000Z';

/**
 * @summary Encodes a clean SVG string into a strict `data:image/svg+xml` URI.
 * @param {String} svg Clean SVG markup
 * @returns {String} `data:image/svg+xml;base64,...` URI
 */
export function encodeSvgDataUri(svg) {
    if (typeof Buffer === 'function') {
        return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
    }

    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/[()]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`
}

/**
 * @summary Generates a deterministic monochrome `currentColor` geometric SVG icon matching real
 * ACP registry SVGs (no hardcoded fill/stroke colors).
 * @param {Object} agent Sample agent entry
 * @param {Number} [index=0] Stable index for shape variety
 * @returns {String} Clean monochrome `currentColor` SVG XML string
 */
export function buildSampleAgentSvg(agent, index = 0) {
    const shape = index % 4;

    if (shape === 0) {
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="currentColor"/></svg>'
    }

    if (shape === 1) {
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><polygon points="12,3 21,19 3,19" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="14" r="2.2" fill="currentColor"/></svg>'
    }

    if (shape === 2) {
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 12.5 L11 15.5 L16.5 9.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    }

    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 10 L11 12 L8 14 M13 14 L16 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
}

export const sampleAcpGalleryAgents = [
    {
        "alreadyInstalled": false,
        "authors": [
            "tao12345666333"
        ],
        "description": "ACP wrapper for Amp - the frontier coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "amp-acp",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/tao12345666333/amp-acp/blob/main/LICENSE",
        "method": "binary",
        "name": "Amp",
        "reason": null,
        "repository": "https://github.com/tao12345666333/amp-acp",
        "runnable": true,
        "source": "public",
        "version": "0.14.0",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Google LLC"
        ],
        "description": "Google’s AI coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "antigravity-acp",
        "license": "proprietary",
        "licenseUrl": "https://antigravity.google/terms",
        "method": "binary",
        "name": "Google Antigravity",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "1.6.2",
        "website": "https://antigravity.google/docs/ide/extensions"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Augment Code <support@augmentcode.com>"
        ],
        "description": "Augment Code's powerful software agent, backed by industry-leading context engine",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "auggie",
        "license": "proprietary",
        "licenseUrl": "https://github.com/augmentcode/auggie/blob/main/LICENSE.md",
        "method": "npx",
        "name": "Auggie CLI",
        "reason": null,
        "repository": "https://github.com/augmentcode/auggie",
        "runnable": true,
        "source": "public",
        "version": "1.3.1",
        "website": "https://www.augmentcode.com/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Autohand AI"
        ],
        "description": "Autohand Code CLI with native ACP support",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "autohand",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/autohandai/code-cli/blob/main/LICENSE",
        "method": "binary",
        "name": "Autohand Code",
        "reason": null,
        "repository": "https://github.com/autohandai/code-cli",
        "runnable": true,
        "source": "public",
        "version": "0.9.16",
        "website": "https://github.com/autohandai/code-cli/blob/main/docs/guides/ACP.md"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "IBM"
        ],
        "description": "IBM Bob is your AI-Powered Development Partner",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "id": "bob",
        "license": "proprietary",
        "licenseUrl": "https://www.ibm.com/support/customer/csol/terms/?id=L-EBQG-R9G8MA",
        "method": "npx",
        "name": "Bob",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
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
        "description": "ACP wrapper for Anthropic's Claude",
        "freeToStart": false,
        "group": "installed",
        "hasIcon": true,
        "id": "claude-acp",
        "license": "proprietary",
        "licenseUrl": "https://github.com/agentclientprotocol/claude-agent-acp/blob/main/LICENSE",
        "method": "binary",
        "name": "Claude Agent",
        "reason": null,
        "repository": "https://github.com/agentclientprotocol/claude-agent-acp",
        "runnable": true,
        "source": "public",
        "version": "0.120.1",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Cline Bot Inc."
        ],
        "description": "Autonomous coding agent CLI - capable of creating/editing files, running commands, using the browser, and more",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "cline",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/cline/cline/blob/main/LICENSE",
        "method": "npx",
        "name": "Cline",
        "reason": null,
        "repository": "https://github.com/cline/cline",
        "runnable": true,
        "source": "public",
        "version": "3.0.77",
        "website": "https://cline.bot/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Tencent Cloud"
        ],
        "description": "Tencent Cloud's official intelligent coding tool",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "codebuddy-code",
        "license": "Proprietary",
        "licenseUrl": "https://www.codebuddy.cn/agreement/",
        "method": "npx",
        "name": "Codebuddy Code",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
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
        "description": "ACP adapter for OpenAI's coding assistant",
        "freeToStart": false,
        "group": "installed",
        "hasIcon": true,
        "id": "codex-acp",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/agentclientprotocol/codex-acp/blob/main/LICENSE",
        "method": "npx",
        "name": "Codex",
        "reason": null,
        "repository": "https://github.com/agentclientprotocol/codex-acp",
        "runnable": true,
        "source": "public",
        "version": "2.18.0",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Snowflake"
        ],
        "description": "Snowflake's Cortex Code coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "cortex-code",
        "license": "proprietary",
        "licenseUrl": "https://www.snowflake.com/en/legal/terms-of-service/",
        "method": "binary",
        "name": "Cortex Code",
        "reason": null,
        "repository": "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code",
        "runnable": true,
        "source": "public",
        "version": "1.0.73",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Corust AI <support@corust.ai>"
        ],
        "description": "Co-building with a seasoned Rust partner.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "corust-agent",
        "license": "GPL-3.0-or-later",
        "licenseUrl": "https://github.com/Corust-ai/corust-agent-release/blob/main/LICENSE",
        "method": "binary",
        "name": "Corust Agent",
        "reason": null,
        "repository": "https://github.com/Corust-ai/corust-agent-release",
        "runnable": true,
        "source": "public",
        "version": "0.6.0",
        "website": "https://corust.ai/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Thomas Wood"
        ],
        "description": "Minimal ACP Native Coding Agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "crow-cli",
        "license": "MIT",
        "licenseUrl": "https://github.com/crow-cli/crow-cli/blob/main/LICENSE.md",
        "method": "binary",
        "name": "crow-cli",
        "reason": null,
        "repository": "https://github.com/crow-cli/crow-cli",
        "runnable": true,
        "source": "public",
        "version": "0.1.56",
        "website": "https://crow-ai.dev"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Cursor"
        ],
        "description": "Cursor's coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "cursor",
        "license": "proprietary",
        "licenseUrl": "https://cursor.com/terms-of-service",
        "method": "binary",
        "name": "Cursor",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "2026.12.23",
        "website": "https://cursor.com/docs/cli/acp"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "LangChain"
        ],
        "description": "Batteries-included AI coding and general purpose agent powered by LangChain.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "deepagents",
        "license": "MIT",
        "licenseUrl": "https://github.com/langchain-ai/deepagentsjs/blob/main/LICENSE",
        "method": "npx",
        "name": "DeepAgents",
        "reason": null,
        "repository": "https://github.com/langchain-ai/deepagentsjs",
        "runnable": true,
        "source": "public",
        "version": "0.1.7",
        "website": "https://docs.langchain.com/oss/javascript/deepagents/overview"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Cognition"
        ],
        "description": "Devin CLI coding agent by Cognition",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "devin",
        "license": "proprietary",
        "licenseUrl": "https://cognition.com/legal/platform-terms-of-service",
        "method": "binary",
        "name": "Devin",
        "reason": null,
        "repository": "https://github.com/CognitionAI/devin-cli",
        "runnable": true,
        "source": "public",
        "version": "3000.18.13",
        "website": "https://docs.devin.ai/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "ArcShips"
        ],
        "description": "A coding agent that puts leading models at your command.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "id": "dimcode",
        "license": "proprietary",
        "licenseUrl": "https://dimagent.cn/terms",
        "method": "npx",
        "name": "DimCode",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "0.5.50",
        "website": "https://dimagent.cn/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Dirac Delta Labs"
        ],
        "description": "Reduces API costs by more than 50%, produces better and faster work. Uses Hash anchored parallel edits, AST manipulation and a whole lot of neat optimizations. Fully Open Source.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "dirac",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/dirac-run/dirac/blob/master/LICENSE",
        "method": "npx",
        "name": "Dirac",
        "reason": null,
        "repository": "https://github.com/dirac-run/dirac",
        "runnable": true,
        "source": "public",
        "version": "0.6.9",
        "website": "https://dirac.run"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Factory AI"
        ],
        "description": "Factory Droid - AI coding agent powered by Factory AI",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "factory-droid",
        "license": "proprietary",
        "licenseUrl": "https://factory.ai/legal/terms",
        "method": "npx",
        "name": "Factory Droid",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "1.42.0",
        "website": "https://factory.ai/product/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "enquiries@fast-agent.ai"
        ],
        "description": "Code and build agents with comprehensive multi-provider support",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "fast-agent",
        "license": "Apache 2.0",
        "licenseUrl": "https://github.com/evalstate/fast-agent/blob/main/LICENSE",
        "method": "uvx",
        "name": "fast-agent",
        "reason": null,
        "repository": "https://github.com/evalstate/fast-agent",
        "runnable": true,
        "source": "public",
        "version": "0.10.66",
        "website": "https://fast-agent.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Google"
        ],
        "description": "Google's official CLI for Gemini",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "gemini",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/google-gemini/gemini-cli/blob/main/LICENSE",
        "method": "npx",
        "name": "Gemini CLI",
        "reason": null,
        "repository": "https://github.com/google-gemini/gemini-cli",
        "runnable": true,
        "source": "public",
        "version": "0.74.1",
        "website": "https://geminicli.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "GitHub"
        ],
        "description": "GitHub's AI pair programmer",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "github-copilot-cli",
        "license": "proprietary",
        "licenseUrl": "https://github.com/github/copilot-cli/blob/main/LICENSE.md",
        "method": "npx",
        "name": "GitHub Copilot",
        "reason": null,
        "repository": "https://github.com/github/copilot-cli",
        "runnable": true,
        "source": "public",
        "version": "1.0.129",
        "website": "https://github.com/features/copilot/cli/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "GitLab"
        ],
        "description": "Use the GitLab Duo CLI as a coding agent in your editor (experimental)",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "gitlab-duo",
        "license": "MIT",
        "licenseUrl": "https://gitlab.com/gitlab-org/editor-extensions/gitlab-lsp/-/blob/main/LICENSE",
        "method": "binary",
        "name": "GitLab Duo",
        "reason": null,
        "repository": "https://gitlab.com/gitlab-org/editor-extensions/gitlab-lsp",
        "runnable": true,
        "source": "public",
        "version": "10.11.0",
        "website": "https://docs.gitlab.com/user/gitlab_duo_cli/use/#use-the-gitlab-duo-cli-in-an-acp-client"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Stefan de Vogelaere"
        ],
        "description": "ACP agent powered by Zhipu AI's GLM Coding Plan models (glm-5.1, glm-5-turbo, glm-4.7, glm-4.5-air). Supports streaming, tool calls, mid-session model switching, image input via Z.AI Coding Plan Vision MCP, and session load/fork/resume with on-disk persistence.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "glm-acp-agent",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/stefandevo/glm-acp-agent/blob/main/LICENSE",
        "method": "npx",
        "name": "GLM Agent",
        "reason": null,
        "repository": "https://github.com/stefandevo/glm-acp-agent",
        "runnable": true,
        "source": "public",
        "version": "1.21.1",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Block"
        ],
        "description": "A local, extensible, open source AI agent that automates engineering tasks",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "goose",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/block/goose/blob/main/LICENSE",
        "method": "binary",
        "name": "Goose",
        "reason": "not available for Windows",
        "repository": "https://github.com/block/goose",
        "runnable": false,
        "source": "public",
        "version": "1.64.0",
        "website": "https://block.github.io/goose/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "xAI"
        ],
        "description": "xAI's coding agent and CLI",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "grok-build",
        "license": "proprietary",
        "licenseUrl": "https://x.ai/legal/terms-of-service",
        "method": "npx",
        "name": "Grok Build",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "1.0.122",
        "website": "https://x.ai/cli"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Burin Labs"
        ],
        "description": "Harn runs .harn agent pipelines as a native ACP coding agent over stdio.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "harn",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/burin-labs/harn/blob/main/LICENSE-APACHE",
        "method": "binary",
        "name": "Harn",
        "reason": "Needs uvx on PATH",
        "repository": "https://github.com/burin-labs/harn",
        "runnable": false,
        "source": "public",
        "version": "0.10.205",
        "website": "https://harnlang.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "JetBrains"
        ],
        "description": "AI Coding Agent by JetBrains",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "junie",
        "license": "proprietary",
        "licenseUrl": "https://www.jetbrains.com/legal/docs/terms/jetbrains-ai-service/",
        "method": "binary",
        "name": "Junie",
        "reason": null,
        "repository": "https://github.com/JetBrains/junie-acp-release",
        "runnable": true,
        "source": "public",
        "version": "4327.12.0",
        "website": "https://junie.jetbrains.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Kilo Code"
        ],
        "description": "The open source coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "kilo",
        "license": "MIT",
        "licenseUrl": "https://github.com/Kilo-Org/kilocode/blob/main/LICENSE",
        "method": "binary",
        "name": "Kilo",
        "reason": null,
        "repository": "https://github.com/Kilo-Org/kilocode",
        "runnable": true,
        "source": "public",
        "version": "7.8.32",
        "website": "https://kilo.ai/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Kimchi"
        ],
        "description": "Coding agent powered by multi-model orchestration",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "id": "kimchi",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/getkimchi/kimchi/blob/master/LICENSE",
        "method": "binary",
        "name": "Kimchi",
        "reason": null,
        "repository": "https://github.com/getkimchi/kimchi",
        "runnable": true,
        "source": "public",
        "version": "1.70.1",
        "website": "https://kimchi.dev"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Moonshot AI"
        ],
        "description": "Archived by Moonshot AI. Use Kimi Code instead",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "kimi",
        "license": "MIT",
        "licenseUrl": "https://github.com/MoonshotAI/kimi-cli/blob/main/LICENSE",
        "method": "binary",
        "name": "Kimi CLI (Legacy)",
        "reason": null,
        "repository": "https://github.com/MoonshotAI/kimi-cli",
        "runnable": true,
        "source": "public",
        "version": "1.52.0",
        "website": "https://moonshotai.github.io/kimi-cli/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Moonshot AI"
        ],
        "description": "Moonshot AI's next-gen coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "kimi-code",
        "license": "MIT",
        "licenseUrl": "https://github.com/MoonshotAI/kimi-code/blob/main/LICENSE",
        "method": "npx",
        "name": "Kimi Code",
        "reason": null,
        "repository": "https://github.com/MoonshotAI/kimi-code",
        "runnable": true,
        "source": "public",
        "version": "2.11.1",
        "website": "https://moonshotai.github.io/kimi-code/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Amazon"
        ],
        "description": "The Kiro coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "kiro",
        "license": "proprietary",
        "licenseUrl": "https://kiro.dev/license/",
        "method": "binary",
        "name": "Kiro CLI",
        "reason": null,
        "repository": "https://github.com/kirodotdev/Kiro",
        "runnable": true,
        "source": "public",
        "version": "3.14.0",
        "website": "https://kiro.dev/docs/cli/acp/"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "MiniMax"
        ],
        "description": "MiniMax Code is an AI coding agent with Agent Client Protocol support.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "minimax-code",
        "license": "MIT",
        "licenseUrl": "https://agent.minimax.io/doc/en/terms-of-service.html",
        "method": "npx",
        "name": "MiniMax Code",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "0.9.2",
        "website": "https://agent.minimax.io"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "femto"
        ],
        "description": "An enhanced AI code assistant built on the Minion framework with rich development tools",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "minion-code",
        "license": "AGPL-3.0",
        "licenseUrl": "https://github.com/femto/minion-code/blob/main/LICENSE",
        "method": "uvx",
        "name": "Minion Code",
        "reason": null,
        "repository": "https://github.com/femto/minion-code",
        "runnable": true,
        "source": "public",
        "version": "0.1.44",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Mistral AI"
        ],
        "description": "Mistral's open-source coding assistant",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "mistral-vibe",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/mistralai/mistral-vibe/blob/main/LICENSE",
        "method": "binary",
        "name": "Mistral Vibe",
        "reason": null,
        "repository": "https://github.com/mistralai/mistral-vibe",
        "runnable": true,
        "source": "public",
        "version": "3.2.8",
        "website": "https://mistral.ai/products/vibe"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Meta"
        ],
        "description": "Meta's coding agent, built for Muse Spark",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "muse-code",
        "license": "proprietary",
        "licenseUrl": "https://dev.meta.ai/legal/terms-of-service",
        "method": "binary",
        "name": "Muse Code",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "1.5.5",
        "website": "https://dev.meta.ai/docs/muse-code"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Compass AI"
        ],
        "description": "Nova by Compass AI - a fully-fledged software engineer at your command",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "nova",
        "license": "proprietary",
        "licenseUrl": "https://github.com/Compass-Agentic-Platform/nova/blob/main/LICENSE",
        "method": "npx",
        "name": "Nova",
        "reason": null,
        "repository": "https://github.com/Compass-Agentic-Platform/nova",
        "runnable": true,
        "source": "public",
        "version": "1.1.71",
        "website": "https://www.compassap.ai/portfolio/nova.html"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Anomaly"
        ],
        "description": "The open source coding agent",
        "freeToStart": true,
        "group": "free",
        "hasIcon": true,
        "id": "opencode",
        "license": "MIT",
        "licenseUrl": "https://github.com/anomalyco/opencode/blob/dev/LICENSE",
        "method": "binary",
        "name": "OpenCode",
        "reason": null,
        "repository": "https://github.com/anomalyco/opencode",
        "runnable": true,
        "source": "public",
        "version": "2.6.7",
        "website": "https://opencode.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Anomaly"
        ],
        "description": "Compatibility entry for existing opencode-v2 installations. Select OpenCode (opencode) for new installations.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "opencode-v2",
        "license": "MIT",
        "licenseUrl": "https://github.com/anomalyco/opencode/blob/dev/LICENSE",
        "method": "binary",
        "name": "OpenCode (legacy ID)",
        "reason": null,
        "repository": "https://github.com/anomalyco/opencode",
        "runnable": true,
        "source": "public",
        "version": "2.6.7",
        "website": "https://opencode.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Sergii Kozak <svkozak@gmail.com>"
        ],
        "description": "ACP adapter for pi coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "pi-acp",
        "license": "MIT",
        "licenseUrl": "https://github.com/svkozak/pi-acp/blob/main/LICENSE",
        "method": "npx",
        "name": "pi ACP",
        "reason": null,
        "repository": "https://github.com/svkozak/pi-acp",
        "runnable": true,
        "source": "public",
        "version": "0.0.36",
        "website": null
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Poolside <feedback@poolside.ai>"
        ],
        "description": "Poolside's coding agent",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "poolside",
        "license": "proprietary",
        "licenseUrl": "https://github.com/poolsideai/pool/blob/main/LICENSE.md",
        "method": "binary",
        "name": "Poolside",
        "reason": null,
        "repository": "https://github.com/poolsideai/pool",
        "runnable": true,
        "source": "public",
        "version": "1.0.16",
        "website": "https://poolside.ai"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Qoder AI"
        ],
        "description": "AI coding assistant with agentic capabilities",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "qoder",
        "license": "proprietary",
        "licenseUrl": "https://qoder.com/product-service?lang=en",
        "method": "npx",
        "name": "Qoder CLI",
        "reason": null,
        "repository": null,
        "runnable": true,
        "source": "public",
        "version": "1.2.6",
        "website": "https://qoder.com"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Alibaba Qwen Team"
        ],
        "description": "Alibaba's Qwen coding assistant",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "qwen-code",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/QwenLM/qwen-code/blob/main/LICENSE",
        "method": "npx",
        "name": "Qwen Code",
        "reason": null,
        "repository": "https://github.com/QwenLM/qwen-code",
        "runnable": true,
        "source": "public",
        "version": "0.32.0",
        "website": "https://qwenlm.github.io/qwen-code-docs/en/users/overview"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "smbCloud"
        ],
        "description": "Local-first coding agent. Runs entirely on your machine with optional on-device LLM inference via Onde.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": false,
        "id": "sigit",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/getsigit/sigit/blob/main/LICENSE",
        "method": "binary",
        "name": "siGit Code",
        "reason": "No binary for this architecture",
        "repository": "https://github.com/getsigit/sigit",
        "runnable": false,
        "source": "public",
        "version": "1.7.13",
        "website": "https://github.com/getsigit/sigit"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "Stakpak Team <contact@stakpak.dev>"
        ],
        "description": "Open-source DevOps agent in Rust with enterprise-grade security",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "stakpak",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/stakpak/agent/blob/main/LICENSE",
        "method": "binary",
        "name": "Stakpak",
        "reason": null,
        "repository": "https://github.com/stakpak/agent",
        "runnable": true,
        "source": "public",
        "version": "0.3.88",
        "website": "https://stakpak.dev"
    },
    {
        "alreadyInstalled": false,
        "authors": [
            "vinhnx"
        ],
        "description": "An open-source coding agent with LLM-native code understanding and robust shell safety. Supports multiple LLM providers with automatic failover and efficient context management.",
        "freeToStart": false,
        "group": "other",
        "hasIcon": true,
        "id": "vtcode",
        "license": "MIT",
        "licenseUrl": "https://github.com/vinhnx/VTCode/blob/main/LICENSE",
        "method": "binary",
        "name": "VT Code",
        "reason": null,
        "repository": "https://github.com/vinhnx/VTCode",
        "runnable": true,
        "source": "public",
        "version": "0.96.14",
        "website": "https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md"
    }
];

export const sampleAcpInspectDetails = {
    "amp-acp": {
        "sizeBytes": 8388608,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/tao12345666333/amp-acp"
    },
    "antigravity-acp": {
        "sizeBytes": 9437184,
        "sizeKnown": true,
        "sourceUrl": "https://antigravity.google/docs/ide/extensions"
    },
    "auggie": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/augmentcode/auggie"
    },
    "autohand": {
        "sizeBytes": 11534336,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/autohandai/code-cli"
    },
    "bob": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://bob.ibm.com"
    },
    "claude-acp": {
        "sizeBytes": 13631488,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/agentclientprotocol/claude-agent-acp"
    },
    "cline": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/cline/cline"
    },
    "codebuddy-code": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://www.codebuddy.cn/cli/"
    },
    "codex-acp": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/agentclientprotocol/codex-acp"
    },
    "cortex-code": {
        "sizeBytes": 17825792,
        "sizeKnown": true,
        "sourceUrl": "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code"
    },
    "corust-agent": {
        "sizeBytes": 18874368,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/Corust-ai/corust-agent-release"
    },
    "crow-cli": {
        "sizeBytes": 19922944,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/crow-cli/crow-cli"
    },
    "cursor": {
        "sizeBytes": 28412928,
        "sizeKnown": true,
        "sourceUrl": "https://downloads.cursor.com/lab/2026.12.23-045d656/darwin/arm64/agent-cli-package.tar.gz"
    },
    "deepagents": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/langchain-ai/deepagentsjs"
    },
    "devin": {
        "sizeBytes": 23068672,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/CognitionAI/devin-cli"
    },
    "dimcode": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://dimagent.cn/"
    },
    "dirac": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/dirac-run/dirac"
    },
    "factory-droid": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://factory.ai/product/cli"
    },
    "fast-agent": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/evalstate/fast-agent"
    },
    "gemini": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/google-gemini/gemini-cli"
    },
    "github-copilot-cli": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/github/copilot-cli"
    },
    "gitlab-duo": {
        "sizeBytes": 30408704,
        "sizeKnown": true,
        "sourceUrl": "https://gitlab.com/gitlab-org/editor-extensions/gitlab-lsp"
    },
    "glm-acp-agent": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/stefandevo/glm-acp-agent"
    },
    "goose": {
        "sizeBytes": 32505856,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/block/goose"
    },
    "grok-build": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://x.ai/cli"
    },
    "harn": {
        "sizeBytes": 9437184,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/burin-labs/harn"
    },
    "junie": {
        "sizeBytes": 10485760,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/JetBrains/junie-acp-release"
    },
    "kilo": {
        "sizeBytes": 11534336,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/Kilo-Org/kilocode"
    },
    "kimchi": {
        "sizeBytes": 12582912,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/getkimchi/kimchi"
    },
    "kimi": {
        "sizeBytes": 13631488,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/MoonshotAI/kimi-cli"
    },
    "kimi-code": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/MoonshotAI/kimi-code"
    },
    "kiro": {
        "sizeBytes": 15728640,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/kirodotdev/Kiro"
    },
    "minimax-code": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://agent.minimax.io"
    },
    "minion-code": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/femto/minion-code"
    },
    "mistral-vibe": {
        "sizeBytes": 18874368,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/mistralai/mistral-vibe"
    },
    "muse-code": {
        "sizeBytes": 19922944,
        "sizeKnown": true,
        "sourceUrl": "https://dev.meta.ai/docs/muse-code"
    },
    "nova": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/Compass-Agentic-Platform/nova"
    },
    "opencode": {
        "sizeBytes": 22020096,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/anomalyco/opencode"
    },
    "opencode-v2": {
        "sizeBytes": 23068672,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/anomalyco/opencode"
    },
    "pi-acp": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/svkozak/pi-acp"
    },
    "poolside": {
        "sizeBytes": 25165824,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/poolsideai/pool"
    },
    "qoder": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://qoder.com"
    },
    "qwen-code": {
        "sizeBytes": null,
        "sizeKnown": false,
        "sourceUrl": "https://github.com/QwenLM/qwen-code"
    },
    "sigit": {
        "sizeBytes": 28311552,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/getsigit/sigit"
    },
    "stakpak": {
        "sizeBytes": 29360128,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/stakpak/agent"
    },
    "vtcode": {
        "sizeBytes": 30408704,
        "sizeKnown": true,
        "sourceUrl": "https://github.com/vinhnx/VTCode"
    }
};

/**
 * @summary Builds a Fleet `listAcpRegistryAgents` envelope from the 46-agent sample fixture.
 * @param {Object}   [options={}]
 * @param {Object[]} [options.agents=sampleAcpGalleryAgents] Override agent entries
 * @param {String}   [options.fetchedAt=SAMPLE_ACP_GALLERY_FETCHED_AT] Snapshot ISO date
 * @param {String|null} [options.lastError] Explicit lastError override
 * @param {Boolean}  [options.offline=false] Mark the catalog as offline/cached with a lastError
 * @param {String}   [options.source] Explicit source override (`live` | `cache` | `bundled`)
 * @param {Boolean}  [options.stale] Explicit stale override
 * @returns {Object} `listAcpRegistryAgents` result envelope
 */
export function createSampleAcpGalleryCatalog({
    agents    = sampleAcpGalleryAgents,
    fetchedAt = SAMPLE_ACP_GALLERY_FETCHED_AT,
    lastError,
    offline   = false,
    source,
    stale
} = {}) {
    return {
        agents   : structuredClone(agents),
        fetchedAt,
        lastError: lastError !== undefined ? lastError : (offline ? 'network unreachable' : null),
        rejected : [],
        source   : source    !== undefined ? source    : (offline ? 'cache' : 'live'),
        stale    : stale     !== undefined ? Boolean(stale) : Boolean(offline),
        version  : '1.0.0'
    }
}

/**
 * @summary Builds a Fleet `inspectAcpRegistryAgent` envelope matching Brain `GalleryService`:
 * `sizeBytes` and `sizeKnown` resolve ONLY when `probeSize: true` is requested, and `sourceUrl`
 * arrives exclusively from inspect (never from the list entries).
 * @param {String}  agentId
 * @param {Object}  [options={}]
 * @param {Object[]} [options.agents=sampleAcpGalleryAgents] Agent list to look up
 * @param {Boolean} [options.probeSize=false] Whether to include probed download size bytes
 * @returns {Object} `inspectAcpRegistryAgent` result envelope
 */
export function createSampleAcpInspectResponse(agentId, {
    agents    = sampleAcpGalleryAgents,
    probeSize = false
} = {}) {
    const agent = agents.find(item => item.id === agentId);

    if (!agent) {
        return {agentId: agentId ?? '', found: false}
    }

    const detail = sampleAcpInspectDetails[agentId] ?? {sizeBytes: null, sizeKnown: false, sourceUrl: null};

    return {
        agentId  : agent.id,
        found    : true,
        ...structuredClone(agent),
        sizeBytes: probeSize ? detail.sizeBytes : null,
        sizeKnown: probeSize ? Boolean(detail.sizeKnown) : false,
        sourceUrl: detail.sourceUrl
    }
}

/**
 * @summary Builds a Fleet `getAcpRegistryIcon` answer for one sample agent, honoring optional SVG
 * overrides. When `sanitizeSvg` (Brain's `svgSanitizer.mjs`) is supplied, overrides pass through
 * the real Fleet sanitizer before returning.
 * @param {String}   agentId
 * @param {Object}   [iconOverrides={}] Map of agentId -> raw SVG string (or null for missing icon)
 * @param {Object}   [options={}]
 * @param {Function} [options.sanitizeSvg=null] Optional Brain `sanitizeSvg` function
 * @returns {Object} `getAcpRegistryIcon` result envelope
 */
export function createSampleAcpIconResponse(agentId, iconOverrides = {}, {sanitizeSvg = null} = {}) {
    if (Object.hasOwn(iconOverrides, agentId)) {
        const override = iconOverrides[agentId];

        if (!override) {
            return {agentId, available: false, reason: 'no-icon'}
        }

        if (typeof sanitizeSvg === 'function') {
            const cleaned = sanitizeSvg(override);

            if (!cleaned?.ok) {
                return {agentId, available: false, reason: cleaned?.reason || 'unsafe-svg'}
            }

            return {
                agentId,
                available  : true,
                cached     : true,
                contentType: 'image/svg+xml',
                dataUri    : cleaned.dataUri,
                sha256     : cleaned.sha256,
                svg        : cleaned.svg
            }
        }

        return {
            agentId,
            available  : true,
            cached     : true,
            contentType: 'image/svg+xml',
            dataUri    : encodeSvgDataUri(override),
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
        dataUri    : encodeSvgDataUri(svg),
        svg
    }
}
