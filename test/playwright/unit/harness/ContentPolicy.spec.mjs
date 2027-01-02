import {expect, test}                                     from '@playwright/test';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir}                                           from 'node:os';
import path                                               from 'node:path';
import {
    CONTENT_SECURITY_POLICY,
    createHarnessAssetResolver,
    isAllowedHarnessAssetPath,
    isHarnessDocumentUrl,
    isHarnessPopupUrl,
    isExternalLinkUrl,
    EXTERNAL_LINK_HOSTS,
    REQUIRED_ASSET_PATHS,
    windowOpenDisposition,
    parseHarnessUrl
} from '../../../../harness/contentPolicy.mjs';

const
    fleetContractRoot = 'node_modules/neo-agent-brain/src/fleet/contract',
    fleetModules      = ['cockpit', 'harnessTypes', 'index', 'launchAuthority', 'mcpServers', 'wire'],
    privateFleetPaths = [
        'node_modules/neo-agent-brain/package.json',
        'node_modules/neo-agent-brain/ai/config.mjs',
        'node_modules/neo-agent-brain/ai/services/fleet/fleetLaunchContract.mjs',
        'node_modules/neo-agent-brain/src/evolution/config.mjs',
        fleetContractRoot + '/private.mjs',
        fleetContractRoot + '/index.mjs.map'
    ];

test.describe('harness content policy', () => {
    let outsideRoot, repoRoot, resolveAsset;

    test.beforeAll(async () => {
        repoRoot    = await mkdtemp(path.join(tmpdir(), 'neo-harness-policy-'));
        outsideRoot = await mkdtemp(path.join(tmpdir(), 'neo-harness-outside-'));

        const files = [
            'apps/agentos/index.html',
            'dist/development/css/src/Global.css',
            'dist/development/resources/fonts/source-code-pro/source-code-pro-latin.woff2',
            'dist/development/resources/fonts/source-sans-3/source-sans-3-latin.woff2',
            'dist/development/resources/theme-hooks.json',
            'node_modules/@fortawesome/fontawesome-free/css/all.min.css',
            'node_modules/@fortawesome/fontawesome-free/webfonts/fa-solid-900.woff2',
            'node_modules/neo.mjs/src/Neo.mjs',
            ...fleetModules.map(name => `${fleetContractRoot}/${name}.mjs`),
            ...privateFleetPaths,
            'resources/images/logo/neo_logo_primary.svg',
            'resources/theme-map.json',
            'src/Neo.mjs'
        ];

        for (const file of files) {
            const target = path.join(repoRoot, file);

            await mkdir(path.dirname(target), {recursive: true});
            await writeFile(target, file)
        }

        await writeFile(path.join(outsideRoot, 'secret.mjs'), 'secret');
        await symlink(path.join(outsideRoot, 'secret.mjs'), path.join(repoRoot, 'src', 'linked-secret.mjs'));

        resolveAsset = await createHarnessAssetResolver(repoRoot)
    });

    test.afterAll(async () => {
        await rm(repoRoot, {force: true, recursive: true});
        await rm(outsideRoot, {force: true, recursive: true})
    });

    test('accepts only the packaged host and dotfile-free canonical paths', () => {
        expect(parseHarnessUrl('app://neo/apps/agentos/index.html')).toMatchObject({
            ok      : true,
            pathname: '/apps/agentos/index.html'
        });
        expect(parseHarnessUrl('app://evil/apps/agentos/index.html').ok).toBe(false);
        expect(parseHarnessUrl('app://neo/.env').ok).toBe(false);
        expect(parseHarnessUrl('app://neo/%2Egit/config').ok).toBe(false);
        expect(parseHarnessUrl('app://neo/apps/agentos/%5C..%5C.env').ok).toBe(false);
        expect(parseHarnessUrl('app://neo/src/Neo.mjs%3A%24DATA').ok).toBe(false)
    });

    test('limits navigation targets to Agent OS HTML documents', () => {
        expect(isHarnessDocumentUrl('app://neo/apps/agentos/index.html')).toBe(true);
        expect(isHarnessDocumentUrl('app://neo/apps/agentos/design/plan.html?mode=review')).toBe(true);
        expect(isHarnessDocumentUrl('app://neo/apps/agentos/app.mjs')).toBe(false);
        expect(isHarnessDocumentUrl('app://neo/src/Neo.mjs')).toBe(false);
        expect(isHarnessDocumentUrl('https://neo/apps/agentos/index.html')).toBe(false);
        expect(isHarnessDocumentUrl('about:blank')).toBe(false)
    });

    test('admits popups at Agent OS HTML documents and the engine staging realm only', () => {
        expect(isHarnessPopupUrl('about:blank')).toBe(true);
        expect(isHarnessPopupUrl('app://neo/apps/agentos/childapps/widget/index.html?tearout=memories')).toBe(true);

        for (const url of [
            'about:blank#staged',
            'about:blank?x=1',
            'about:srcdoc',
            'data:text/html,<p>x</p>',
            'https://neo/apps/agentos/index.html',
            'app://neo/apps/agentos/app.mjs',
            'app://evil/apps/agentos/index.html'
        ]) {
            expect(isHarnessPopupUrl(url), url).toBe(false)
        }
    });

    test('hands only an https link on an allowlisted host with no credentials to the system browser; the in-app window is denied either way', () => {
        expect(EXTERNAL_LINK_HOSTS).toEqual(['github.com']);

        for (const url of [
            'https://github.com/neomjs/neo/pull/19379',
            'https://github.com/neomjs/neo-agent-institution/issues/493#issuecomment-1',
            'https://github.com/'
        ]) {
            expect(isExternalLinkUrl(url), url).toBe(true);
            expect(windowOpenDisposition(url), url).toEqual({action: 'deny', openExternal: true})
        }

        for (const url of [
            'http://github.com/neomjs/neo/pull/1',
            'https://gitlab.com/neomjs/neo',
            'https://evil.github.com.example/x',
            'https://user:secret@github.com/neomjs/neo',
            'https://user@github.com/neomjs/neo',
            'javascript:alert(1)',
            'file:///etc/passwd',
            'app://neo/apps/agentos/app.mjs',
            'data:text/html,<p>x</p>',
            'not a url',
            ''
        ]) {
            expect(isExternalLinkUrl(url), url).toBe(false);
            expect(windowOpenDisposition(url), url).toEqual({action: 'deny', openExternal: false})
        }

        // The harness's own popups keep their allow; nothing about them leaves the shell.
        expect(windowOpenDisposition('about:blank')).toEqual({action: 'allow', openExternal: false});
        expect(windowOpenDisposition('app://neo/apps/agentos/childapps/widget/index.html?tearout=memories')).toEqual({action: 'allow', openExternal: false})
    });

    test('defines a restrictive policy with only the named passive-image exception', () => {
        expect(CONTENT_SECURITY_POLICY).toContain("default-src 'self'");
        expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
        expect(CONTENT_SECURITY_POLICY).toContain(
            "img-src 'self' data: https://github.com https://avatars.githubusercontent.com"
        );
        expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval');
        expect(CONTENT_SECURITY_POLICY).not.toContain("script-src 'self' https://")
    });

    test('serves only explicit application source and asset surfaces', async () => {
        for (const url of [
            'app://neo/apps/agentos/index.html',
            'app://neo/dist/development/css/src/Global.css',
            'app://neo/dist/development/resources/fonts/source-code-pro/source-code-pro-latin.woff2',
            'app://neo/dist/development/resources/fonts/source-sans-3/source-sans-3-latin.woff2',
            'app://neo/node_modules/@fortawesome/fontawesome-free/css/all.min.css',
            'app://neo/node_modules/@fortawesome/fontawesome-free/webfonts/fa-solid-900.woff2',
            'app://neo/node_modules/neo.mjs/src/Neo.mjs',
            'app://neo/resources/images/logo/neo_logo_primary.svg',
            'app://neo/resources/theme-map.json',
            'app://neo/src/Neo.mjs'
        ]) {
            expect((await resolveAsset(url)).ok, url).toBe(true)
        }

        await expect(resolveAsset('app://neo/dist/development/resources/fonts/source-sans-3/source-sans-3-latin.woff2')).resolves.toMatchObject({
            contentType: 'font/woff2',
            ok         : true,
            reason     : 'allowed'
        });
        await expect(resolveAsset('app://neo/dist/development/resources/fonts/source-code-pro/source-code-pro-latin.woff2')).resolves.toMatchObject({
            contentType: 'font/woff2',
            ok         : true,
            reason     : 'allowed'
        });
        await expect(resolveAsset('app://neo/dist/development/resources/theme-hooks.json')).resolves.toMatchObject({
            ok    : false,
            reason: 'not-allowlisted'
        });
        await expect(resolveAsset('app://neo/dist/development/resources/fonts/.hidden.woff2')).resolves.toMatchObject({
            ok    : false,
            reason: 'path'
        });

        expect(isAllowedHarnessAssetPath('/ai/config.mjs')).toBe(false);
        expect(isAllowedHarnessAssetPath('/package.json')).toBe(false)
    });

    test('every font URL referenced by the installed Engine Global.css is allowlisted when resolved from dist/development/css/src', async () => {
        const
            globalCssPath = path.resolve(import.meta.dirname, '../../../../node_modules/neo.mjs/resources/css/src/Global.css'),
            css           = await readFile(globalCssPath, 'utf8'),
            urls          = [...css.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].map(match => match[1]);

        expect(urls.length, 'Engine Global.css declares font URLs').toBeGreaterThan(0);

        for (const relUrl of urls) {
            const resolved = path.posix.resolve('/dist/development/css/src', relUrl);

            expect(isAllowedHarnessAssetPath(resolved), `${relUrl} -> ${resolved}`).toBe(true)
        }
    });

    test('requires the paired theme-neo global stylesheet instead of retired split dark/light theme assets', () => {
        expect(REQUIRED_ASSET_PATHS).toContain('/dist/development/css/theme-neo/Global.css');
        expect(REQUIRED_ASSET_PATHS).not.toContain('/dist/development/css/theme-neo-dark/Global.css');
        expect(REQUIRED_ASSET_PATHS).not.toContain('/dist/development/css/theme-neo-light/Global.css')
    });

    test('serves the public Fleet contract graph while denying existing private and unclassified package files', async () => {
        for (const name of fleetModules) {
            await expect(resolveAsset(`app://neo/${fleetContractRoot}/${name}.mjs`)).resolves.toMatchObject({
                contentType: 'text/javascript; charset=utf-8',
                ok         : true
            })
        }

        for (const file of privateFleetPaths) {
            await expect(resolveAsset(`app://neo/${file}`), file).resolves.toMatchObject({
                ok    : false,
                reason: 'not-allowlisted'
            })
        }
    });

    test('every module the installed Brain contract index re-exports is allowlisted — a pin that widens the contract reds here, not in the packaged smoke', async () => {
        const
            indexPath = path.resolve(import.meta.dirname, '../../../../', fleetContractRoot, 'index.mjs'),
            reexports = [...(await readFile(indexPath, 'utf8')).matchAll(/export \* from '\.\/([\w-]+)\.mjs'/g)].map(match => match[1]);

        expect(reexports.length, 'the installed contract index re-exports its sibling modules').toBeGreaterThan(0);

        for (const name of reexports) {
            expect(isAllowedHarnessAssetPath(`/${fleetContractRoot}/${name}.mjs`), `${name}.mjs is allowlisted`).toBe(true)
        }
    });

    test('denies repository secrets and unrelated content', async () => {
        for (const url of [
            'app://neo/.env',
            'app://neo/.git/config',
            'app://neo/.codex/config.toml',
            'app://neo/ai/config.mjs',
            'app://neo/package.json'
        ]) {
            expect((await resolveAsset(url)).ok, url).toBe(false)
        }
    });

    test('fails closed for missing files and symlinks escaping the repo root', async () => {
        await expect(resolveAsset('app://neo/src/missing.mjs')).resolves.toMatchObject({
            ok    : false,
            reason: 'missing'
        });
        await expect(resolveAsset('app://neo/src/linked-secret.mjs')).resolves.toMatchObject({
            ok    : false,
            reason: 'containment'
        })
    });
});
