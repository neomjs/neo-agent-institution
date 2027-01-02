import Base                 from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import SeatTranscriptFormat from './SeatTranscriptFormat.mjs';

/**
 * @summary Reconciles live chunked text and thought streams (`openSeatStream` `chunk` frames)
 * against their durable committed entries (`kind: 'message'` and `kind: 'thought'`).
 *
 * Tracks per-stream accumulated text and `sentLen` cursors so duplicate chunks, overlapping
 * snapshot prefixes, and `reset: true` resync frames produce zero duplicate text and identical
 * AG-UI event streams to replaying durable transcript history.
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
     * @summary Clears all open live stream buffers on seat/session reset.
     */
    reset() {
        this.openStreams.clear()
    }

    /**
     * @summary Builds the stable lookup key for an open live text/thought stream buffer.
     * @param {Object}      criteria
     * @param {String|null} [criteria.id=null]
     * @param {String}      criteria.kind
     * @param {String|null} [criteria.role=null]
     * @param {String}      criteria.sessionKey
     * @param {Number}      criteria.turn
     * @returns {String}
     */
    streamKey({id=null, kind, role=null, sessionKey, turn}) {
        const normalizedRole = role === 'assistant' ? 'agent' : (role ?? '');

        return `${sessionKey}:t${turn}:${kind}:${normalizedRole}:${id ?? ''}`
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
                const suffix = incoming.slice(stream.sentLen);

                stream.buffer  = incoming;
                stream.sentLen = incoming.length;

                return suffix.length > 0 ? {delta: suffix, replace: false} : null
            }

            stream.buffer  = incoming;
            stream.sentLen = incoming.length;

            return {delta: incoming, replace: true}
        }

        if (incoming.length === 0) return null;

        const end = offset + incoming.length;

        if (end <= stream.sentLen) return null;

        if (offset < stream.sentLen) {
            const
                overlap = stream.sentLen - offset,
                suffix  = incoming.slice(overlap);

            stream.buffer += suffix;
            stream.sentLen = stream.buffer.length;

            return suffix.length > 0 ? {delta: suffix, replace: false} : null
        }

        stream.buffer += incoming;
        stream.sentLen = stream.buffer.length;

        return {delta: incoming, replace: false}
    }

    /**
     * @summary Creates and registers an open live stream descriptor with deterministic IDs.
     * @param {Object}      options
     * @param {String|null} options.id
     * @param {String}      options.key
     * @param {String}      options.kind
     * @param {String|null} options.role
     * @param {Object}      options.turnState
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
            messageId = turnState.userIndex === 0
                ? `${turnState.key}:user`
                : `${turnState.key}:user:${turnState.userIndex}`;
            partId    = messageId
        } else {
            messageId = turnState.assistantId;
            partId    = `${turnState.key}:text:${turnState.textIndex}`
        }

        const entry = {attachParentId, buffer: '', id, key, kind, messageId, partId, role, sentLen: 0};

        this.openStreams.set(key, entry);
        return entry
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

        const
            me            = this,
            kind          = data.kind === 'thought' ? 'thought' : 'message',
            role          = kind === 'thought' ? null : (data.role === 'user' ? 'user' : 'agent'),
            sessionKey    = translator.resolveSessionKey(data.sessionId),
            turn          = Number.isInteger(data.turn) && data.turn >= 0 ? data.turn : 0,
            streamId      = SeatTranscriptFormat.nonEmptyString(data.id),
            key           = me.streamKey({id: streamId, kind, role, sessionKey, turn}),
            lastCommitted = translator.lastSeqBySession.get(sessionKey) ?? 0;

        if (Number.isInteger(data.baseSeq) && data.baseSeq < lastCommitted && !me.openStreams.has(key)) {
            return []
        }

        const
            turnState = translator.getTurnState(sessionKey, turn),
            events    = [],
            incoming  = typeof data.text === 'string' ? data.text : '',
            offset    = Number.isInteger(data.offset) && data.offset >= 0 ? data.offset : 0,
            isReset   = data.reset === true;

        let stream = me.openStreams.get(key);

        if (!stream) {
            stream = me.openStreamEntry({id: streamId, key, kind, role, turnState});

            if (kind === 'thought') {
                translator.ensureRunOpen(turnState, events);
                events.push({
                    messageId: stream.partId,
                    ...(stream.attachParentId ? {parentMessageId: stream.attachParentId} : {}),
                    type     : 'REASONING_MESSAGE_START'
                })
            } else if (role === 'user') {
                events.push({
                    messageId: stream.messageId,
                    partId   : stream.partId,
                    role     : 'user',
                    type     : 'TEXT_MESSAGE_START'
                })
            } else {
                translator.ensureRunOpen(turnState, events);
                turnState.hasAssistantMessage = true;
                events.push({
                    messageId: stream.messageId,
                    partId   : stream.partId,
                    role     : 'assistant',
                    type     : 'TEXT_MESSAGE_START'
                })
            }
        }

        const deltaSpec = me.computeChunkDelta(stream, {incoming, isReset, offset});

        if (deltaSpec) {
            if (kind === 'thought') {
                events.push({
                    delta    : deltaSpec.delta,
                    messageId: stream.partId,
                    ...(stream.attachParentId ? {parentMessageId: stream.attachParentId} : {}),
                    ...(deltaSpec.replace ? {replace: true} : {}),
                    type     : 'REASONING_MESSAGE_CONTENT'
                })
            } else {
                events.push({
                    delta    : deltaSpec.delta,
                    messageId: stream.messageId,
                    partId   : stream.partId,
                    ...(deltaSpec.replace ? {replace: true} : {}),
                    role     : role === 'user' ? 'user' : 'assistant',
                    type     : 'TEXT_MESSAGE_CONTENT'
                })
            }
        }

        return events
    }

    /**
     * @summary Translates one committed `kind: 'message'` durable entry, reconciling against any
     * matching open live stream so history and live delivery yield identical records.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @param {Object}   translator Owning {@link AgentOS.util.SeatTranscriptTranslator}
     */
    translateCommittedMessage(entry, turnState, events, translator) {
        const
            me        = this,
            isUser    = entry.role === 'user',
            roleKey   = isUser ? 'user' : 'agent',
            agRole    = isUser ? 'user' : 'assistant',
            streamId  = SeatTranscriptFormat.nonEmptyString(entry.id),
            key       = me.streamKey({id: streamId, kind: 'message', role: roleKey, sessionKey: turnState.sessionKey, turn: turnState.turn}),
            fallback  = me.streamKey({id: null, kind: 'message', role: roleKey, sessionKey: turnState.sessionKey, turn: turnState.turn}),
            stream    = me.openStreams.get(key) ?? me.openStreams.get(fallback) ?? null,
            finalText = typeof entry.text === 'string' && entry.text.length > 0
                ? entry.text
                : SeatTranscriptFormat.summarizeBlocks(entry.blocks),
            metadata  = SeatTranscriptFormat.buildMessageMetadata(entry);

        if (stream) {
            me.openStreams.delete(stream.key);

            if (finalText !== stream.buffer) {
                const deltaSpec = me.computeChunkDelta(stream, {incoming: finalText, isReset: true, offset: 0});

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

        const
            messageId = isUser
                ? (turnState.userIndex === 0 ? `${turnState.key}:user` : `${turnState.key}:user:${turnState.userIndex}`)
                : turnState.assistantId,
            partId    = isUser ? messageId : `${turnState.key}:text:${turnState.textIndex}`;

        isUser ? turnState.userIndex++ : turnState.textIndex++;

        events.push({messageId, partId, role: agRole, timestamp: entry.ts ?? null, type: 'TEXT_MESSAGE_START'});

        if (finalText.length > 0) {
            events.push({delta: finalText, messageId, partId, role: agRole, type: 'TEXT_MESSAGE_CONTENT'})
        }

        events.push({
            messageId,
            ...(metadata ? {metadata} : {}),
            partId,
            timestamp: entry.ts ?? null,
            type     : 'TEXT_MESSAGE_END'
        })
    }

    /**
     * @summary Translates one committed `kind: 'thought'` durable entry, reconciling against any
     * open live thought stream.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @param {Object}   translator Owning {@link AgentOS.util.SeatTranscriptTranslator}
     */
    translateCommittedThought(entry, turnState, events, translator) {
        const
            me        = this,
            streamId  = SeatTranscriptFormat.nonEmptyString(entry.id),
            key       = me.streamKey({id: streamId, kind: 'thought', role: null, sessionKey: turnState.sessionKey, turn: turnState.turn}),
            fallback  = me.streamKey({id: null, kind: 'thought', role: null, sessionKey: turnState.sessionKey, turn: turnState.turn}),
            stream    = me.openStreams.get(key) ?? me.openStreams.get(fallback) ?? null,
            finalText = typeof entry.text === 'string' && entry.text.length > 0
                ? entry.text
                : SeatTranscriptFormat.summarizeBlocks(entry.blocks);

        if (stream) {
            me.openStreams.delete(stream.key);

            if (finalText !== stream.buffer) {
                const deltaSpec = me.computeChunkDelta(stream, {incoming: finalText, isReset: true, offset: 0});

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

        const
            partId         = `${turnState.key}:thought:${turnState.thoughtIndex}`,
            attachParentId = turnState.hasAssistantMessage ? turnState.assistantId : null;

        turnState.thoughtIndex++;

        events.push({
            messageId: partId,
            ...(attachParentId ? {parentMessageId: attachParentId} : {}),
            timestamp: entry.ts ?? null,
            type     : 'REASONING_MESSAGE_START'
        });

        if (finalText.length > 0) {
            events.push({
                delta    : finalText,
                messageId: partId,
                ...(attachParentId ? {parentMessageId: attachParentId} : {}),
                type     : 'REASONING_MESSAGE_CONTENT'
            })
        }

        events.push({messageId: partId, timestamp: entry.ts ?? null, type: 'REASONING_MESSAGE_END'})
    }
}

export default Neo.setupClass(SeatStreamReconciler);
