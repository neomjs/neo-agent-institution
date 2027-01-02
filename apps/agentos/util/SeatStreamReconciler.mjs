import Base                 from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import SeatTranscriptFormat from './SeatTranscriptFormat.mjs';

/**
 * @summary Reconciles live chunked text and thought streams (`openSeatStream` `chunk` frames)
 * against their durable committed entries (`kind: 'message'` and `kind: 'thought'`).
 *
 * Tracks per-stream accumulated text and `sentLen` cursors so duplicate chunks, overlapping
 * snapshot prefixes, `reset: true` resync frames, and truncated durable commits preserve full live
 * text without duplication while history loads render the preview and its full size.
 *
 * @class AgentOS.util.SeatStreamReconciler
 * @extends Neo.core.Base
 */
class SeatStreamReconciler extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatStreamReconciler'
         * @protected
         */
        className: 'AgentOS.util.SeatStreamReconciler'
    }

    /**
     * Open live text/thought streams awaiting their durable commit, keyed by stream key.
     * @member {Map<String, Object>} openStreams=null
     * @protected
     */
    openStreams = null

    /**
     * @summary Initializes the open-stream buffer map.
     * @param {Object} config
     */
    construct(config) {
        super.construct(config);
        this.openStreams = new Map()
    }

    /**
     * @summary Computes the unseen delta (or replacement) for an incoming chunk against an open
     * stream's accumulated buffer and `sentLen` cursor, returning `null` for duplicates.
     * @param {Object}  stream
     * @param {Object}  chunk
     * @param {String}  chunk.incoming
     * @param {Boolean} chunk.isReset
     * @param {Number}  chunk.offset
     * @returns {{delta: String, replace: Boolean}|null}
     */
    computeChunkDelta(stream, {incoming, isReset, offset}) {
        if (isReset) {
            if (incoming === stream.buffer) return null;

            if (incoming.startsWith(stream.buffer)) {
                let suffix = incoming.slice(stream.sentLen);

                stream.buffer  = incoming;
                stream.sentLen = incoming.length;
                return suffix.length > 0 ? {delta: suffix, replace: false} : null
            }

            stream.buffer  = incoming;
            stream.sentLen = incoming.length;
            return {delta: incoming, replace: true}
        }

        if (incoming.length === 0) return null;

        let end = offset + incoming.length;

        if (end <= stream.sentLen) return null;

        if (offset < stream.sentLen) {
            let suffix = incoming.slice(stream.sentLen - offset);

            stream.buffer += suffix;
            stream.sentLen = stream.buffer.length;
            return suffix.length > 0 ? {delta: suffix, replace: false} : null
        }

        stream.buffer += incoming;
        stream.sentLen = stream.buffer.length;
        return {delta: incoming, replace: false}
    }

    /**
     * @summary Finds and removes a matching open live stream by explicit id or anonymous fallback.
     * @param {Object} criteria
     * @returns {Object|null}
     * @protected
     */
    consumeOpenStream({id, kind, role, sessionKey, turn}) {
        let me     = this,
            stream = me.openStreams.get(me.streamKey({id, kind, role, sessionKey, turn}))
                ?? me.openStreams.get(me.streamKey({id: null, kind, role, sessionKey, turn}))
                ?? null;

        if (stream) me.openStreams.delete(stream.key);
        return stream
    }

    /**
     * @summary Creates and registers an open live stream descriptor with deterministic IDs.
     * @param {Object} options
     * @returns {Object}
     * @protected
     */
    openStreamEntry({id, key, kind, role, turnState}) {
        let attachParentId = null,
            messageId, partId;

        if (kind === 'thought') {
            messageId      = turnState.assistantId;
            partId         = `${turnState.key}:thought:${turnState.thoughtIndex}`;
            attachParentId = turnState.hasAssistantMessage ? turnState.assistantId : null
        } else if (role === 'user') {
            messageId = turnState.userIndex === 0 ? `${turnState.key}:user` : `${turnState.key}:user:${turnState.userIndex}`;
            partId    = messageId
        } else {
            messageId = turnState.assistantId;
            partId    = `${turnState.key}:text:${turnState.textIndex}`
        }

        let entry = {attachParentId, buffer: '', id, key, kind, messageId, partId, role, sentLen: 0};

        this.openStreams.set(key, entry);
        return entry
    }

    /**
     * @summary Clears all open live stream buffers on seat/session reset.
     */
    reset() {
        this.openStreams.clear()
    }

    /**
     * @summary Resolves the final committed text for a message or thought entry. When the durable
     * record was truncated, keeps the live stream buffer verbatim only if its UTF-8 byte length
     * reaches the recorded full size (`bytes`); otherwise shows the longer of live vs stored preview
     * followed by the plain-word truncation notice.
     * @param {{bytes: Number|null, text: String, truncated: Boolean}} extracted
     * @param {{buffer: String}|null}                                  stream
     * @returns {String}
     * @protected
     */
    resolveCommittedText(extracted, stream) {
        if (!extracted.truncated) return extracted.text;

        let live = stream?.buffer ?? '';

        if (live.length > 0 && Number.isFinite(extracted.bytes) && extracted.bytes > 0) {
            let liveBytes = new TextEncoder().encode(live).byteLength;

            if (liveBytes >= extracted.bytes) return live
        }

        let bestText = live.length >= extracted.text.length ? live : extracted.text;

        return SeatTranscriptFormat.formatTruncatedText({bytes: extracted.bytes, text: bestText})
    }

    /**
     * @summary Builds the stable lookup key for an open live text/thought stream buffer.
     * @param {Object} criteria
     * @returns {String}
     */
    streamKey({id=null, kind, role=null, sessionKey, turn}) {
        return `${sessionKey}:t${turn}:${kind}:${role === 'assistant' ? 'agent' : (role ?? '')}:${id ?? ''}`
    }

    /**
     * @summary Translates one committed `kind: 'message'` durable entry, keeping full live text
     * when the stored entry was truncated and showing the preview + size when loaded from history.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @param {Object}   translator Owning {@link AgentOS.util.SeatTranscriptTranslator}
     */
    translateCommittedMessage(entry, turnState, events, translator) {
        let me        = this,
            isUser    = entry.role === 'user',
            roleKey   = isUser ? 'user' : 'agent',
            agRole    = isUser ? 'user' : 'assistant',
            stream    = me.consumeOpenStream({
                id        : SeatTranscriptFormat.nonEmptyString(entry.id),
                kind      : 'message',
                role      : roleKey,
                sessionKey: turnState.sessionKey,
                turn      : turnState.turn
            }),
            extracted = SeatTranscriptFormat.extractEntryText(entry),
            finalText = me.resolveCommittedText(extracted, stream),
            metadata  = SeatTranscriptFormat.buildMessageMetadata(entry);

        if (stream) {
            if (finalText !== stream.buffer) {
                let deltaSpec = me.computeChunkDelta(stream, {incoming: finalText, isReset: true, offset: 0});

                if (deltaSpec) {
                    events.push({
                        delta    : deltaSpec.delta,
                        messageId: stream.messageId,
                        partId   : stream.partId,
                        ...(deltaSpec.replace ? {replace: true} : {}),
                        role     : agRole,
                        type     : 'TEXT_MESSAGE_CONTENT'
                    })
                }
            }

            events.push({
                messageId: stream.messageId,
                ...(metadata ? {metadata} : {}),
                partId   : stream.partId,
                timestamp: entry.ts ?? null,
                type     : 'TEXT_MESSAGE_END'
            });
            isUser ? turnState.userIndex++ : turnState.textIndex++;
            return
        }

        if (!isUser) {
            translator.ensureRunOpen(turnState, events);
            turnState.hasAssistantMessage = true
        }

        let messageId = isUser
                ? (turnState.userIndex === 0 ? `${turnState.key}:user` : `${turnState.key}:user:${turnState.userIndex}`)
                : turnState.assistantId,
            partId    = isUser ? messageId : `${turnState.key}:text:${turnState.textIndex}`;

        isUser ? turnState.userIndex++ : turnState.textIndex++;

        events.push({messageId, partId, role: agRole, timestamp: entry.ts ?? null, type: 'TEXT_MESSAGE_START'});
        if (finalText.length > 0) events.push({delta: finalText, messageId, partId, role: agRole, type: 'TEXT_MESSAGE_CONTENT'});
        events.push({messageId, ...(metadata ? {metadata} : {}), partId, timestamp: entry.ts ?? null, type: 'TEXT_MESSAGE_END'})
    }

    /**
     * @summary Translates one committed `kind: 'thought'` durable entry without discarding live
     * text on truncated commits or fabricating a start timestamp from the commit timestamp.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @param {Object}   translator Owning {@link AgentOS.util.SeatTranscriptTranslator}
     */
    translateCommittedThought(entry, turnState, events, translator) {
        let me        = this,
            stream    = me.consumeOpenStream({
                id        : SeatTranscriptFormat.nonEmptyString(entry.id),
                kind      : 'thought',
                role      : null,
                sessionKey: turnState.sessionKey,
                turn      : turnState.turn
            }),
            extracted = SeatTranscriptFormat.extractEntryText(entry),
            finalText = me.resolveCommittedText(extracted, stream);

        if (stream) {
            if (finalText !== stream.buffer) {
                let deltaSpec = me.computeChunkDelta(stream, {incoming: finalText, isReset: true, offset: 0});

                if (deltaSpec) {
                    events.push({
                        delta    : deltaSpec.delta,
                        messageId: stream.partId,
                        ...(stream.attachParentId ? {parentMessageId: stream.attachParentId} : {}),
                        ...(deltaSpec.replace ? {replace: true} : {}),
                        type     : 'REASONING_MESSAGE_CONTENT'
                    })
                }
            }

            events.push({messageId: stream.partId, timestamp: entry.ts ?? null, type: 'REASONING_MESSAGE_END'});
            turnState.thoughtIndex++;
            return
        }

        translator.ensureRunOpen(turnState, events);

        let partId         = `${turnState.key}:thought:${turnState.thoughtIndex++}`,
            attachParentId = turnState.hasAssistantMessage ? turnState.assistantId : null,
            parentOpt      = attachParentId ? {parentMessageId: attachParentId} : {};

        events.push({
            messageId: partId,
            ...parentOpt,
            ...(entry.startedAt != null ? {timestamp: entry.startedAt} : {}),
            type     : 'REASONING_MESSAGE_START'
        });
        if (finalText.length > 0) events.push({delta: finalText, messageId: partId, ...parentOpt, type: 'REASONING_MESSAGE_CONTENT'});
        events.push({messageId: partId, timestamp: entry.ts ?? null, type: 'REASONING_MESSAGE_END'})
    }

    /**
     * @summary Translates one live `chunk` stream payload with strict `offset` deduplication and
     * overlapping snapshot prefix slicing.
     * @param {Object|null} data
     * @param {Object}      translator Owning {@link AgentOS.util.SeatTranscriptTranslator}
     * @returns {Object[]}
     */
    translateLiveChunk(data, translator) {
        if (!data || typeof data !== 'object') return [];

        let me            = this,
            kind          = data.kind === 'thought' ? 'thought' : 'message',
            role          = kind === 'thought' ? null : (data.role === 'user' ? 'user' : 'agent'),
            sessionKey    = translator.resolveSessionKey(data.sessionId),
            turn          = Number.isInteger(data.turn) && data.turn >= 0 ? data.turn : 0,
            streamId      = SeatTranscriptFormat.nonEmptyString(data.id),
            key           = me.streamKey({id: streamId, kind, role, sessionKey, turn}),
            lastCommitted = translator.lastSeqBySession.get(sessionKey) ?? 0;

        if (Number.isInteger(data.baseSeq) && data.baseSeq < lastCommitted && !me.openStreams.has(key)) return [];

        let turnState = translator.getTurnState(sessionKey, turn),
            events    = [],
            incoming  = typeof data.text === 'string' ? data.text : '',
            offset    = Number.isInteger(data.offset) && data.offset >= 0 ? data.offset : 0,
            stream    = me.openStreams.get(key);

        if (!stream) {
            stream = me.openStreamEntry({id: streamId, key, kind, role, turnState});

            if (kind === 'thought') {
                translator.ensureRunOpen(turnState, events);
                events.push({
                    messageId: stream.partId,
                    ...(stream.attachParentId ? {parentMessageId: stream.attachParentId} : {}),
                    type     : 'REASONING_MESSAGE_START'
                })
            } else {
                if (role !== 'user') {
                    translator.ensureRunOpen(turnState, events);
                    turnState.hasAssistantMessage = true
                }
                events.push({
                    messageId: stream.messageId,
                    partId   : stream.partId,
                    role     : role === 'user' ? 'user' : 'assistant',
                    type     : 'TEXT_MESSAGE_START'
                })
            }
        }

        let deltaSpec = me.computeChunkDelta(stream, {incoming, isReset: data.reset === true, offset});

        if (deltaSpec) {
            events.push(kind === 'thought'
                ? {
                    delta    : deltaSpec.delta,
                    messageId: stream.partId,
                    ...(stream.attachParentId ? {parentMessageId: stream.attachParentId} : {}),
                    ...(deltaSpec.replace ? {replace: true} : {}),
                    type     : 'REASONING_MESSAGE_CONTENT'
                }
                : {
                    delta    : deltaSpec.delta,
                    messageId: stream.messageId,
                    partId   : stream.partId,
                    ...(deltaSpec.replace ? {replace: true} : {}),
                    role     : role === 'user' ? 'user' : 'assistant',
                    type     : 'TEXT_MESSAGE_CONTENT'
                })
        }

        return events
    }
}

export default Neo.setupClass(SeatStreamReconciler);
