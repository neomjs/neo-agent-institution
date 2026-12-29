import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

const
    ALLOWED_SVG_TAGS = new Map([
        ['svg', 'svg'], ['g', 'g'], ['defs', 'defs'], ['symbol', 'symbol'],
        ['path', 'path'], ['circle', 'circle'], ['ellipse', 'ellipse'], ['rect', 'rect'],
        ['line', 'line'], ['polyline', 'polyline'], ['polygon', 'polygon'],
        ['text', 'text'], ['tspan', 'tspan'], ['use', 'use'],
        ['lineargradient', 'linearGradient'], ['radialgradient', 'radialGradient'],
        ['stop', 'stop'], ['clippath', 'clipPath'], ['mask', 'mask'],
        ['title', 'title'], ['desc', 'desc']
    ]),
    ALLOWED_SVG_ATTRS = new Map([
        ['id', 'id'], ['xmlns', 'xmlns'], ['xmlns:xlink', 'xmlns:xlink'],
        ['viewbox', 'viewBox'], ['preserveaspectratio', 'preserveAspectRatio'],
        ['width', 'width'], ['height', 'height'],
        ['x', 'x'], ['y', 'y'], ['x1', 'x1'], ['y1', 'y1'], ['x2', 'x2'], ['y2', 'y2'],
        ['cx', 'cx'], ['cy', 'cy'], ['r', 'r'], ['rx', 'rx'], ['ry', 'ry'],
        ['fx', 'fx'], ['fy', 'fy'], ['dx', 'dx'], ['dy', 'dy'],
        ['d', 'd'], ['points', 'points'], ['transform', 'transform'],
        ['href', 'href'], ['xlink:href', 'xlink:href'],
        ['fill', 'fill'], ['fill-opacity', 'fill-opacity'], ['fill-rule', 'fill-rule'],
        ['stroke', 'stroke'], ['stroke-width', 'stroke-width'],
        ['stroke-linecap', 'stroke-linecap'], ['stroke-linejoin', 'stroke-linejoin'],
        ['stroke-miterlimit', 'stroke-miterlimit'], ['stroke-dasharray', 'stroke-dasharray'],
        ['stroke-dashoffset', 'stroke-dashoffset'], ['stroke-opacity', 'stroke-opacity'],
        ['opacity', 'opacity'], ['color', 'color'], ['display', 'display'], ['visibility', 'visibility'],
        ['clip-path', 'clip-path'], ['clip-rule', 'clip-rule'], ['mask', 'mask'],
        ['offset', 'offset'], ['stop-color', 'stop-color'], ['stop-opacity', 'stop-opacity'],
        ['gradientunits', 'gradientUnits'], ['gradienttransform', 'gradientTransform'],
        ['spreadmethod', 'spreadMethod'], ['clippathunits', 'clipPathUnits'],
        ['font-family', 'font-family'], ['font-size', 'font-size'],
        ['font-weight', 'font-weight'], ['text-anchor', 'text-anchor'],
        ['aria-hidden', 'aria-hidden'], ['role', 'role']
    ]),
    DRAWABLE_SVG_TAGS   = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'text', 'tspan', 'use']),
    HREF_ALLOWED_TAGS   = new Set(['use', 'linearGradient', 'radialGradient']),
    TEXT_ALLOWED_TAGS   = new Set(['text', 'tspan', 'title', 'desc']),
    DANGEROUS_SCHEMES   = Object.freeze(['javascript:', 'vbscript:', 'livescript:', 'data:', 'file:', 'expression(', 'behavior:']),
    LOCAL_FRAGMENT_RE   = /^#[A-Za-z_][A-Za-z0-9._:-]*$/,
    MAX_SVG_CHARS       = 131072,
    MAX_SVG_ELEMENTS    = 2048,
    MAX_SVG_DEPTH       = 48,
    SVG_DATA_URI_PREFIX = /^data:image\/svg\+xml(?:\s*;\s*charset=utf-?8)?(\s*;\s*base64)?,(.*)$/i,
    XML_NAME_RE         = /^[A-Za-z_][A-Za-z0-9._:-]*$/;

function escapeXmlAttr(value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

function escapeXmlText(value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
}

function isSafeSvgAttrValue(value) {
    let normalized = value.replace(/[\u0000-\u0020\u007F-\u009F\u200B-\u200F\uFEFF]+/g, '').toLowerCase();

    if (DANGEROUS_SCHEMES.some(token => normalized.includes(token))) {
        return false
    }

    let lower = value.toLowerCase(),
        pos   = 0;

    while (pos < lower.length) {
        let idx = lower.indexOf('url(', pos);

        if (idx === -1) {
            break
        }

        let close = value.indexOf(')', idx + 4);

        if (close === -1) {
            return false
        }

        let inner = value.slice(idx + 4, close).trim();

        if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith('\'') && inner.endsWith('\''))) {
            inner = inner.slice(1, -1).trim()
        }

        if (!LOCAL_FRAGMENT_RE.test(inner)) {
            return false
        }

        pos = close + 1
    }

    return true
}

function skipBangDecl(input, start) {
    let i = start + 2, bracketDepth = 0, angleDepth = 1, quote = null;

    while (i < input.length) {
        let ch = input[i++];

        if (quote) {
            if (ch === quote) quote = null;
            continue
        }

        if (ch === '"' || ch === '\'') quote = ch;
        else if (ch === '[') bracketDepth++;
        else if (ch === ']' && bracketDepth > 0) bracketDepth--;
        else if (ch === '<' && bracketDepth > 0) angleDepth++;
        else if (ch === '>') {
            angleDepth--;
            if (angleDepth === 0 && bracketDepth === 0) return i
        }
    }

    return -1
}

function tokenizeSvgXml(input) {
    let tokens = [], i = 0;

    while (i < input.length) {
        let lt = input.indexOf('<', i);

        if (lt === -1) {
            if (i < input.length) tokens.push({type: 'text', value: input.slice(i)});
            break
        }

        if (lt > i) {
            tokens.push({type: 'text', value: input.slice(i, lt)})
        }

        if (input.startsWith('<!--', lt)) {
            let end = input.indexOf('-->', lt + 4);

            if (end === -1) return null;
            i = end + 3;
            continue
        }

        if (input.startsWith('<![CDATA[', lt)) {
            let end = input.indexOf(']]>', lt + 9);

            if (end === -1) return null;
            tokens.push({type: 'text', value: input.slice(lt + 9, end)});
            i = end + 3;
            continue
        }

        if (input.startsWith('<?', lt)) {
            let end = input.indexOf('?>', lt + 2);

            if (end === -1) return null;
            i = end + 2;
            continue
        }

        if (input.startsWith('<!', lt)) {
            let nextIdx = skipBangDecl(input, lt);

            if (nextIdx === -1) return null;
            i = nextIdx;
            continue
        }

        if (input[lt + 1] === '/') {
            let gt = input.indexOf('>', lt + 2);

            if (gt === -1) return null;
            let rawClose = input.slice(lt + 2, gt).trim(),
                spIdx    = rawClose.search(/\s/),
                name     = spIdx === -1 ? rawClose : rawClose.slice(0, spIdx);

            if (!XML_NAME_RE.test(name)) return null;
            tokens.push({name, type: 'close'});
            i = gt + 1;
            continue
        }

        let cursor = lt + 1;

        while (cursor < input.length && !/[\s/>]/.test(input[cursor])) cursor++;

        let tagName = input.slice(lt + 1, cursor);

        if (!XML_NAME_RE.test(tagName)) return null;

        let attrs = [], selfClosing = false;

        while (cursor < input.length) {
            while (cursor < input.length && /\s/.test(input[cursor])) cursor++;
            if (cursor >= input.length) return null;

            if (input[cursor] === '>') {
                cursor++;
                break
            }

            if (input[cursor] === '/' && input[cursor + 1] === '>') {
                selfClosing = true;
                cursor += 2;
                break
            }

            let attrStart = cursor;

            while (cursor < input.length && !/[\s=/>"'<]/.test(input[cursor])) cursor++;

            let attrName = input.slice(attrStart, cursor);

            if (!attrName) return null;

            while (cursor < input.length && /\s/.test(input[cursor])) cursor++;

            let attrVal = '';

            if (input[cursor] === '=') {
                cursor++;
                while (cursor < input.length && /\s/.test(input[cursor])) cursor++;
                if (cursor >= input.length) return null;

                let q = input[cursor];

                if (q === '"' || q === '\'') {
                    cursor++;
                    let valStart = cursor;

                    while (cursor < input.length && input[cursor] !== q) cursor++;
                    if (cursor >= input.length) return null;
                    attrVal = input.slice(valStart, cursor);
                    cursor++
                } else {
                    let valStart = cursor;

                    while (cursor < input.length && !/[\s>]/.test(input[cursor])) {
                        if (input[cursor] === '/' && input[cursor + 1] === '>') break;
                        cursor++
                    }

                    attrVal = input.slice(valStart, cursor)
                }
            }

            attrs.push({name: attrName, value: attrVal})
        }

        tokens.push({attrs, name: tagName, selfClosing, type: 'open'});
        i = cursor
    }

    return tokens
}

function serializeSvgNode(node) {
    if (node.type === 'text') {
        return escapeXmlText(node.value)
    }

    let attrsStr = node.attrs.length > 0
        ? ' ' + node.attrs.map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`).join(' ')
        : '';

    if (node.children.length === 0) {
        return `<${node.tag}${attrsStr}/>`
    }

    return `<${node.tag}${attrsStr}>${node.children.map(serializeSvgNode).join('')}</${node.tag}>`
}

/**
 * @summary Allowlist XML tokenizer and re-serializer for ACP gallery SVG icons.
 *
 * Refuses foreign URLs, drops every non-allowlisted element and its entire subtree (`script`,
 * `foreignObject`, `style`, `iframe`, `image`, `animate`, `a`, etc.), strips every `on*` event
 * handler and external `url(...)` / `href`, and emits clean canonical `data:image/svg+xml` URIs
 * (or `null` for letter fallback when nothing drawable survives).
 *
 * @class AgentOS.util.AcpSvgSanitizer
 * @extends Neo.core.Base
 */
class AcpSvgSanitizer extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.AcpSvgSanitizer'
         * @protected
         */
        className: 'AgentOS.util.AcpSvgSanitizer'
    }

    /**
     * @summary Converts raw SVG or a `data:image/svg+xml` URI into a strictly sanitized UTF-8
     * `data:image/svg+xml;charset=utf-8,...` URI, rejecting foreign URLs outright.
     * @param {String|null} input Raw SVG markup or `data:image/svg+xml` URI
     * @returns {String|null} Clean `data:image/svg+xml;charset=utf-8,...` URI, or null
     */
    static sanitizeDataUri(input) {
        if (typeof input !== 'string' || !input.trim() || input.length > MAX_SVG_CHARS * 2) {
            return null
        }

        let trimmed = input.trim(),
            rawSvg  = null,
            match   = trimmed.match(SVG_DATA_URI_PREFIX);

        if (match) {
            let isBase64 = Boolean(match[1]),
                payload  = match[2] || '';

            try {
                rawSvg = isBase64 ? globalThis.atob(payload) : decodeURIComponent(payload)
            } catch {
                return null
            }
        } else if (trimmed.startsWith('<')) {
            rawSvg = trimmed
        } else {
            return null
        }

        let cleaned = AcpSvgSanitizer.sanitizeMarkup(rawSvg);

        return cleaned ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleaned)}` : null
    }

    /**
     * @summary Allowlist-parses and re-serializes raw SVG markup without regex tag stripping.
     * @param {String} rawSvg Candidate SVG XML string
     * @returns {String|null} Canonical cleaned `<svg>...</svg>` string, or null when unsafe or empty
     */
    static sanitizeMarkup(rawSvg) {
        if (typeof rawSvg !== 'string' || rawSvg.length === 0 || rawSvg.length > MAX_SVG_CHARS) {
            return null
        }

        let source = rawSvg.charCodeAt(0) === 0xFEFF ? rawSvg.slice(1) : rawSvg,
            tokens = tokenizeSvgXml(source);

        if (!tokens) {
            return null
        }

        let root         = null,
            stack        = [],
            skipDepth    = 0,
            elementCount = 0,
            hasDrawable  = false;

        for (let token of tokens) {
            if (token.type === 'text') {
                if (skipDepth === 0 && stack.length > 0 && TEXT_ALLOWED_TAGS.has(stack.at(-1).tag) && token.value) {
                    stack.at(-1).children.push({type: 'text', value: token.value})
                }
                continue
            }

            if (token.type === 'close') {
                if (skipDepth > 0) {
                    skipDepth--;
                    continue
                }

                let closeLower = token.name.toLowerCase();

                if (stack.length > 0 && stack.at(-1).lower === closeLower) {
                    stack.pop()
                }
                continue
            }

            let lower = token.name.toLowerCase();

            if (skipDepth > 0) {
                if (!token.selfClosing) skipDepth++;
                continue
            }

            if (!root && lower !== 'svg') {
                return null
            }

            let canonicalTag = ALLOWED_SVG_TAGS.get(lower);

            if (!canonicalTag) {
                if (!token.selfClosing) skipDepth++;
                continue
            }

            if (++elementCount > MAX_SVG_ELEMENTS || stack.length >= MAX_SVG_DEPTH) {
                return null
            }

            let isRoot = !root,
                attrs  = new Map();

            for (let {name, value} of token.attrs) {
                let attrLower = name.trim().toLowerCase();

                if (!attrLower || attrLower.startsWith('on') || !ALLOWED_SVG_ATTRS.has(attrLower)) {
                    continue
                }

                let canonicalAttr = ALLOWED_SVG_ATTRS.get(attrLower);

                if (canonicalAttr === 'xmlns') {
                    if (isRoot && value.trim() === 'http://www.w3.org/2000/svg') {
                        attrs.set('xmlns', 'http://www.w3.org/2000/svg')
                    }
                    continue
                }

                if (canonicalAttr === 'xmlns:xlink') {
                    if (isRoot && value.trim() === 'http://www.w3.org/1999/xlink') {
                        attrs.set('xmlns:xlink', 'http://www.w3.org/1999/xlink')
                    }
                    continue
                }

                if (canonicalAttr === 'href' || canonicalAttr === 'xlink:href') {
                    let trimmedRef = value.trim();

                    if (HREF_ALLOWED_TAGS.has(canonicalTag) && LOCAL_FRAGMENT_RE.test(trimmedRef)) {
                        attrs.set(canonicalAttr, trimmedRef)
                    }
                    continue
                }

                if (!isSafeSvgAttrValue(value)) {
                    continue
                }

                attrs.set(canonicalAttr, value)
            }

            if (isRoot) {
                attrs.set('xmlns', 'http://www.w3.org/2000/svg')
            }

            let node = {attrs: [...attrs.entries()], children: [], lower, tag: canonicalTag, type: 'element'};

            if (DRAWABLE_SVG_TAGS.has(canonicalTag)) {
                hasDrawable = true
            }

            if (isRoot) {
                root = node
            } else {
                stack.at(-1).children.push(node)
            }

            if (!token.selfClosing) {
                stack.push(node)
            }
        }

        return root && hasDrawable ? serializeSvgNode(root) : null
    }
}

export default Neo.setupClass(AcpSvgSanitizer);
