import EventReducer from '../../../node_modules/neo.mjs/src/chat/EventReducer.mjs';

/**
 * @summary Thin subclass of {@link Neo.chat.EventReducer} adapting AG-UI events produced by
 * {@link AgentOS.util.SeatTranscriptTranslator} to the cockpit's seat-conversation store.
 *
 * Implements {@link #onActivitySnapshot} to upsert `{type: 'plan', ...}` message parts, reconciles
 * timestamps and carrier-message adoption so live streaming and history replay produce identical
 * {@link Neo.chat.model.Message} records, maps cancelled turns and cancelled tool calls to
 * `'stopped'`, and deduplicates repeated interrupt parts by id.
 *
 * @class AgentOS.fleet.SeatEventReducer
 * @extends Neo.chat.EventReducer
 */
class SeatEventReducer extends EventReducer {
    static config = {
        /**
         * @member {String} className='AgentOS.fleet.SeatEventReducer'
         * @protected
         */
        className: 'AgentOS.fleet.SeatEventReducer',
        /**
         * @member {String} ntype='fm-seat-event-reducer'
         * @protected
         */
        ntype: 'fm-seat-event-reducer'
    }

    /**
     * @summary Adopts an open reasoning carrier draft onto `event.messageId` before handlers that
     * target the turn's assistant message directly (`ACTIVITY_SNAPSHOT`, `RUN_FINISHED`).
     * @param {Object} event AG-UI event carrying `messageId`
     * @param {Object} ctx   Active batch context
     * @protected
     */
    adoptCarrierForMessage(event, ctx) {
        const messageId = event?.messageId;

        if (!messageId || this.hasMessage(messageId, ctx)) return;

        const run = this.ensureActiveRun(event);

        if (run?.reasoningCarrierMessageId && run.reasoningCarrierMessageId !== messageId) {
            this.adoptMessageId({
                ctx,
                newId: messageId,
                oldId: run.reasoningCarrierMessageId
            })
        }
    }

    /**
     * @summary Writes or updates a `{type: 'plan', ...}` part on the target assistant message when
     * an AG-UI `ACTIVITY_SNAPSHOT` with `activityType === 'plan'` arrives.
     * @param {Object} event AG-UI `ACTIVITY_SNAPSHOT` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onActivitySnapshot(event, ctx) {
        if (event?.activityType !== 'plan') return;

        const
            me        = this,
            run       = me.ensureActiveRun(event),
            content   = event.content && typeof event.content === 'object' ? event.content : {},
            timestamp = me.formatTimestamp(event.timestamp),
            messageId = event.messageId ?? run.lastAssistantMessageId ?? me.nextId('msg', ctx);

        me.adoptCarrierForMessage({messageId, runId: event.runId}, ctx);

        const draft = me.ensureMessageDraft({
            ctx,
            defaults: {
                createdAt: timestamp,
                role     : 'assistant',
                status   : 'streaming'
            },
            messageId
        });

        run.touchedMessageIds.add(draft.id);
        if (draft.status === 'streaming') run.openMessageIds.add(draft.id);
        if (draft.role === 'assistant')   run.lastAssistantMessageId = draft.id;

        if (timestamp && draft.createdAt == null) {
            draft.createdAt = timestamp;
            draft.dirtyFields.add('createdAt')
        }

        const
            partId        = event.partId ?? `${draft.id}:plan:${content.planId ?? 'default'}`,
            existingIndex = draft.parts.findIndex(part => part.type === 'plan' && part.id === partId),
            nextPart      = {
                content  : content.content ?? null,
                count    : content.count ?? null,
                entries  : Array.isArray(content.entries) ? content.entries.map(item => ({...item})) : [],
                id       : partId,
                path     : content.path ?? null,
                planId   : content.planId ?? null,
                planType : content.planType ?? 'items',
                preview  : content.preview ?? null,
                removed  : Boolean(content.removed),
                truncated: Boolean(content.truncated),
                type     : 'plan',
                updatedAt: timestamp ?? (existingIndex !== -1 ? draft.parts[existingIndex].updatedAt ?? null : null)
            };

        if (existingIndex !== -1) {
            Object.assign(me.clonePartAt(draft, existingIndex), nextPart)
        } else {
            draft.clonedParts.add(nextPart);
            me.cloneDraftParts(draft).push(nextPart)
        }
    }

    /**
     * @summary Supports `replace: true` reasoning updates when an agent corrects buffered text.
     * @param {Object} event AG-UI `REASONING_MESSAGE_CONTENT` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onReasoningMessageContent(event, ctx) {
        if (event?.replace === true) {
            const {part} = this.ensureReasoningPart(event, ctx);

            part.text = ''
        }

        super.onReasoningMessageContent(event, ctx)
    }

    /**
     * @summary Reconciles message `createdAt` and reasoning `startedAt` from the committed entry
     * timestamp when live chunks had no timestamp before commit.
     * @param {Object} event AG-UI `REASONING_MESSAGE_END` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onReasoningMessageEnd(event, ctx) {
        super.onReasoningMessageEnd(event, ctx);

        const timestamp = this.formatTimestamp(event?.timestamp);

        if (!timestamp) return;

        const
            partId   = event.messageId ?? event.reasoningId,
            existing = partId ? this.findReasoningPart(partId, ctx) : null;

        if (!existing) return;

        const
            {draft, index} = existing,
            part           = draft.parts[index];

        if (part.startedAt == null) {
            this.clonePartAt(draft, index).startedAt = timestamp
        }

        if (draft.createdAt == null) {
            draft.createdAt = timestamp;
            draft.dirtyFields.add('createdAt')
        }
    }

    /**
     * @summary Adopts any reasoning carrier onto `event.messageId`, deduplicates interrupts by id,
     * marks cancelled turns `'stopped'`, and reconciles terminal metadata and timestamps.
     * @param {Object} event AG-UI `RUN_FINISHED` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onRunFinished(event, ctx) {
        const me = this;

        me.adoptCarrierForMessage(event, ctx);

        // Deduplicate any incoming interrupt whose id already exists on the target message so
        // repeated permission frames update in place instead of appending a second interrupt part.
        let filteredEvent = event;

        if (event?.outcome?.type === 'interrupt' && Array.isArray(event.outcome.interrupts)) {
            const
                targetDraft = event.messageId ? me.getDraft(event.messageId, ctx) : null,
                remaining   = [];

            for (const item of event.outcome.interrupts) {
                const
                    partId = item?.id,
                    index  = partId && targetDraft
                        ? targetDraft.parts.findIndex(part => part.type === 'interrupt' && part.id === partId)
                        : -1;

                if (index !== -1) {
                    Object.assign(me.clonePartAt(targetDraft, index), me.createInterruptPart({ctx, item}))
                } else {
                    remaining.push(item)
                }
            }

            if (remaining.length !== event.outcome.interrupts.length) {
                filteredEvent = {
                    ...event,
                    outcome: {
                        ...event.outcome,
                        interrupts: remaining
                    }
                }
            }
        }

        super.onRunFinished(filteredEvent, ctx);

        const
            targetDraft = event?.messageId ? me.getDraft(event.messageId, ctx) : null,
            timestamp   = me.formatTimestamp(event?.timestamp);

        if (!targetDraft) return;

        if (timestamp && targetDraft.createdAt == null) {
            targetDraft.createdAt = timestamp;
            targetDraft.dirtyFields.add('createdAt')
        }

        if (event?.metadata) {
            me.mergeMetadata(targetDraft, event.metadata)
        }

        if (event?.outcome?.type === 'cancelled') {
            if (targetDraft.status !== 'stopped') {
                targetDraft.status = 'stopped';
                targetDraft.dirtyFields.add('status')
            }

            me.mergeMetadata(targetDraft, {
                interrupted: true,
                stopReason : event.outcome.stopReason ?? 'cancelled'
            })
        }
    }

    /**
     * @summary Supports `replace: true` text updates when an agent corrects buffered content.
     * @param {Object} event AG-UI `TEXT_MESSAGE_CONTENT` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onTextMessageContent(event, ctx) {
        if (event?.replace === true) {
            const
                draft  = this.ensureTextDraft(event, ctx),
                partId = event.partId ?? draft.id,
                index  = draft.parts.findIndex(item => item.type === 'text' && item.id === partId);

            if (index !== -1) {
                this.clonePartAt(draft, index).text = ''
            }
        }

        super.onTextMessageContent(event, ctx)
    }

    /**
     * @summary Reconciles message `createdAt` from the committed entry timestamp when live chunks
     * opened the draft without a timestamp.
     * @param {Object} event AG-UI `TEXT_MESSAGE_END` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onTextMessageEnd(event, ctx) {
        super.onTextMessageEnd(event, ctx);

        const timestamp = this.formatTimestamp(event?.timestamp);

        if (!timestamp || !event?.messageId) return;

        const draft = this.getDraft(event.messageId, ctx);

        if (draft && draft.createdAt == null) {
            draft.createdAt = timestamp;
            draft.dirtyFields.add('createdAt')
        }
    }

    /**
     * @summary Supports `replace: true` when a committed tool call supplies updated arguments.
     * @param {Object} event AG-UI `TOOL_CALL_ARGS` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onToolCallArgs(event, ctx) {
        if (event?.replace === true) {
            const {part} = this.ensureToolCallPart(event, ctx);

            part.args = ''
        }

        super.onToolCallArgs(event, ctx)
    }

    /**
     * @summary Reconciles `startedAt` and `createdAt` from the committed tool timestamp and maps
     * cancelled tool calls to `'stopped'`.
     * @param {Object} event AG-UI `TOOL_CALL_RESULT` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onToolCallResult(event, ctx) {
        super.onToolCallResult(event, ctx);

        const existing = event?.toolCallId ? this.findToolCall(event.toolCallId, ctx) : null;

        if (!existing) return;

        const
            {draft, index} = existing,
            part           = draft.parts[index],
            timestamp      = this.formatTimestamp(event.timestamp);

        if (event.status === 'stopped' || event.status === 'cancelled') {
            this.clonePartAt(draft, index).status = 'stopped'
        }

        if (timestamp) {
            if (part.startedAt == null) {
                this.clonePartAt(draft, index).startedAt = timestamp
            }

            if (draft.createdAt == null) {
                draft.createdAt = timestamp;
                draft.dirtyFields.add('createdAt')
            }
        }
    }
}

export default Neo.setupClass(SeatEventReducer);
