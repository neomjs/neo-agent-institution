import EventReducer from '../../../node_modules/neo.mjs/src/chat/EventReducer.mjs';

const
    openToolCallStatuses = new Set(['pending', 'running', 'streaming', 'waiting']),
    turnPrefixRe         = /^(.+:t\d+):/;

/**
 * @summary Thin subclass of {@link Neo.chat.EventReducer} adapting AG-UI events produced by
 * {@link AgentOS.util.SeatTranscriptTranslator} to the cockpit's seat-conversation store.
 *
 * Implements {@link #onActivitySnapshot} to upsert `{type: 'plan', ...}` parts, places late-flushed
 * user prompts ahead of their turn's assistant card so live and reloaded records match in order,
 * merges cross-page split turns when prepending older history, ensures failed turns always mark
 * their assistant message `'failed'` with the failure reason, and maps cancelled turns/tools to
 * `'stopped'`.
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
     * target the turn's assistant message directly.
     * @param {Object} event AG-UI event carrying `messageId`
     * @param {Object} ctx   Active batch context
     * @protected
     */
    adoptCarrierForMessage(event, ctx) {
        let messageId = event?.messageId;

        if (!messageId || this.hasMessage(messageId, ctx)) return;

        let run = this.ensureActiveRun(event);

        if (run?.reasoningCarrierMessageId && run.reasoningCarrierMessageId !== messageId) {
            this.adoptMessageId({ctx, newId: messageId, oldId: run.reasoningCarrierMessageId})
        }
    }

    /**
     * @summary Sets `draft.createdAt` from `timestamp` when still unset.
     * @param {Object|null} draft     Target message draft
     * @param {String|null} timestamp Formatted ISO timestamp
     * @protected
     */
    backfillCreatedAt(draft, timestamp) {
        if (draft && timestamp && draft.createdAt == null) {
            draft.createdAt = timestamp;
            draft.dirtyFields.add('createdAt')
        }
    }

    /**
     * @summary Commits batch drafts while ensuring a turn's user prompt always precedes its own
     * assistant record, even when a live plan, tool call, or thought opened the assistant card
     * before the prompt flushed.
     * @param {Object} ctx Active batch context
     * @protected
     */
    commitBatch(ctx) {
        let me          = this,
            {store}     = me,
            latePrompts = [],
            ordered     = [],
            keptOrder   = [];

        for (const messageId of ctx.addedOrder) {
            let draft   = ctx.drafts.get(messageId),
                prefix  = draft?.isNew && draft.role === 'user' ? me.extractTurnPrefix(messageId) : null,
                asstIdx = prefix
                    ? ordered.findIndex(id => ctx.drafts.get(id)?.role === 'assistant' && me.extractTurnPrefix(id) === prefix)
                    : -1;

            asstIdx !== -1 ? ordered.splice(asstIdx, 0, messageId) : ordered.push(messageId)
        }

        for (const messageId of ordered) {
            let draft  = ctx.drafts.get(messageId),
                prefix = draft?.isNew && draft.role === 'user' ? me.extractTurnPrefix(messageId) : null;

            if (prefix && me.findTurnAssistantIndex(prefix) !== -1) {
                latePrompts.push({
                    item: {
                        createdAt: draft.createdAt, id    : draft.id,    metadata: draft.metadata,
                        parentId : draft.parentId,  parts : draft.parts, role    : draft.role,
                        status   : draft.status
                    },
                    prefix
                })
            } else {
                keptOrder.push(messageId)
            }
        }

        ctx.addedOrder = keptOrder;
        super.commitBatch(ctx);

        for (const {item, prefix} of latePrompts) {
            let insertAt = me.findTurnAssistantIndex(prefix);

            insertAt !== -1 ? store.insert(insertAt, [item]) : store.add([item])
        }
    }

    /**
     * @summary Extracts the `${sessionKey}:t${turn}` prefix from a deterministic seat message id.
     * @param {String|null|undefined} messageId
     * @returns {String|null}
     * @protected
     */
    extractTurnPrefix(messageId) {
        let match = typeof messageId === 'string' ? turnPrefixRe.exec(messageId) : null;

        return match ? match[1] : null
    }

    /**
     * @summary Locates an existing `interrupt` part matching `requestId` or `partId` across open
     * batch drafts and committed store records.
     * @param {Object}      data
     * @param {Object}      data.ctx
     * @param {String|null} [data.partId=null]
     * @param {String|null} [data.requestId=null]
     * @returns {{draft: Object, index: Number}|null}
     * @protected
     */
    findInterruptPart({ctx, partId=null, requestId=null}) {
        let me      = this,
            {store} = me,
            matches = part => part?.type === 'interrupt' && (
                (requestId && part.metadata?.requestId === requestId) ||
                (partId && part.id === partId)
            );

        for (const draft of ctx.drafts.values()) {
            let idx = draft.parts.findIndex(matches);

            if (idx !== -1) return {draft, index: idx}
        }

        if (!store) return null;

        for (let i = store.count - 1; i >= 0; i--) {
            let rec   = store.getAt(i),
                parts = Array.isArray(rec?.parts) ? rec.parts : null,
                idx   = parts ? parts.findIndex(matches) : -1;

            if (idx !== -1) {
                let draft = me.getDraft(rec.id, ctx);

                if (draft) {
                    let draftIdx = draft.parts.findIndex(matches);

                    if (draftIdx !== -1) return {draft, index: draftIdx}
                }
            }
        }

        return null
    }

    /**
     * @summary Finds the earliest index in {@link #store} holding an assistant record for `prefix`.
     * @param {String} prefix Turn prefix (`${sessionKey}:t${turn}`)
     * @returns {Number}
     * @protected
     */
    findTurnAssistantIndex(prefix) {
        let {store} = this,
            i, len, rec;

        if (!store) return -1;

        for (i = 0, len = store.count; i < len; i++) {
            rec = store.getAt(i);
            if (rec?.role === 'assistant' && this.extractTurnPrefix(rec.id) === prefix) return i
        }

        return -1
    }

    /**
     * @summary Finalizes every still-streaming message, open tool/reasoning part (including
     * `'waiting'` permission tool calls), and unresolved permission interrupt in {@link #store} as
     * `'stopped'` / `'cancelled'` when the live seat stops mid-answer before a durable `turn_end`
     * arrives, matching on-disk `turn_end interrupted` semantics.
     * @param {Object}      [options={}]
     * @param {String}      [options.stopReason='interrupted'] Recorded stop reason metadata
     * @param {String|null} [options.timestamp=null]           Optional ISO instant for open part end times
     * @returns {Number} Number of message records finalized
     */
    interruptOpenMessages({stopReason='interrupted', timestamp=null}={}) {
        let me        = this,
            {store}   = me,
            endedAt   = me.formatTimestamp(timestamp),
            updated   = 0,
            completedTurn, i, len, parts, partsChanged, patch, rec;

        if (!store) return 0;

        for (i = 0, len = store.count; i < len; i++) {
            rec = store.getAt(i);

            if (!rec) continue;

            partsChanged = false;
            parts        = Array.isArray(rec.parts)
                ? rec.parts.map(part => {
                    if (!part) return part;

                    if (part.type === 'toolCall' && openToolCallStatuses.has(part.status)) {
                        partsChanged = true;
                        return {
                            ...part,
                            ...(endedAt && part.endedAt == null ? {endedAt} : {}),
                            status: 'stopped'
                        }
                    }

                    if (part.type === 'interrupt' && part.resolution == null) {
                        partsChanged = true;
                        return {
                            ...part,
                            resolution: {
                                outcome: 'cancelled',
                                reason : 'seat stopped',
                                ...(endedAt ? {resolvedAt: endedAt} : {}),
                                status : 'cancelled'
                            }
                        }
                    }

                    if (part.type === 'reasoning' && part.endedAt == null && rec.status === 'streaming') {
                        partsChanged = true;
                        return {
                            ...part,
                            ...(endedAt ? {endedAt} : {})
                        }
                    }

                    return part
                })
                : null;

            if (rec.status !== 'streaming' && !partsChanged) continue;

            completedTurn = rec.status !== 'streaming' && Boolean(rec.metadata?.stopReason) && !rec.metadata?.interrupted;
            patch         = partsChanged ? {parts} : {};

            if (!completedTurn) {
                patch.metadata = {
                    ...(rec.metadata || {}),
                    interrupted: true,
                    stopReason
                };

                if (rec.status !== 'failed') {
                    patch.status = 'stopped'
                }
            }

            rec.set(patch);
            updated++
        }

        if (updated > 0) me.resetRun();
        return updated
    }

    /**
     * @summary Prepends an older page's parts in front of an existing turn record's parts without
     * losing cross-page entries or duplicating overlapping tool calls, plans, or interrupts.
     * @param {Object}   data
     * @param {Number}   data.beforeSeq     Cursor boundary separating older and newer pages
     * @param {Object[]} data.existingParts Parts currently on the live record (newer half)
     * @param {Object[]} data.olderParts    Parts translated from the older page (older half)
     * @returns {Object[]}
     */
    mergeOlderParts({beforeSeq, existingParts, olderParts}) {
        let newerByEntity = new Map(),
            usedIds       = new Set(),
            consumedNewer = new Set(),
            prefix        = [],
            i, part;

        for (i = 0; i < existingParts.length; i++) {
            part = existingParts[i];

            if (part?.id) {
                usedIds.add(part.id);

                if ((part.type === 'toolCall' || part.type === 'plan' || part.type === 'interrupt') && !newerByEntity.has(`${part.type}:${part.id}`)) {
                    newerByEntity.set(`${part.type}:${part.id}`, i)
                }
            }
        }

        for (const olderPart of olderParts) {
            if (!olderPart) continue;

            let isEntity = olderPart.type === 'toolCall' || olderPart.type === 'plan' || olderPart.type === 'interrupt',
                newerIdx = isEntity && olderPart.id ? newerByEntity.get(`${olderPart.type}:${olderPart.id}`) : undefined;

            if (newerIdx !== undefined && !consumedNewer.has(newerIdx)) {
                consumedNewer.add(newerIdx);

                let newerPart = existingParts[newerIdx];

                prefix.push(olderPart.type === 'toolCall'
                    ? {
                        ...olderPart,
                        ...newerPart,
                        args      : newerPart.args || olderPart.args,
                        metadata  : olderPart.metadata || newerPart.metadata
                            ? {...(olderPart.metadata || {}), ...(newerPart.metadata || {})}
                            : null,
                        name      : newerPart.name || olderPart.name,
                        parsedArgs: newerPart.parsedArgs ?? olderPart.parsedArgs,
                        startedAt : olderPart.startedAt ?? newerPart.startedAt
                    }
                    : newerPart);
                continue
            }

            if (olderPart.id && usedIds.has(olderPart.id)) {
                let candidate = `${olderPart.id}:p${beforeSeq}`,
                    suffix    = 1;

                while (usedIds.has(candidate)) {
                    candidate = `${olderPart.id}:p${beforeSeq}-${++suffix}`
                }

                usedIds.add(candidate);
                prefix.push({...olderPart, id: candidate})
            } else {
                if (olderPart.id) usedIds.add(olderPart.id);
                prefix.push(olderPart)
            }
        }

        for (i = 0; i < existingParts.length; i++) {
            if (!consumedNewer.has(i)) prefix.push(existingParts[i])
        }

        return prefix
    }

    /**
     * @summary Merges an older cross-page half into its already-loaded turn record in the live
     * store, keeping older parts in front, earliest `createdAt`, merged metadata, and newer status.
     * @param {Object} data
     * @param {Number} data.beforeSeq Cursor boundary separating older and newer pages
     * @param {Object} data.existing  Live store record (newer half)
     * @param {Object} data.older     Translated older-page record (older half)
     */
    mergeOlderRecord({beforeSeq, existing, older}) {
        let patch = {
            parts: this.mergeOlderParts({
                beforeSeq,
                existingParts: Array.isArray(existing.parts) ? existing.parts : [],
                olderParts   : Array.isArray(older.parts) ? older.parts : []
            })
        };

        if (older.createdAt && (!existing.createdAt || String(older.createdAt) < String(existing.createdAt))) {
            patch.createdAt = older.createdAt
        }

        if (older.metadata && Object.keys(older.metadata).length > 0) {
            patch.metadata = {...older.metadata, ...(existing.metadata || {})}
        }

        existing.set(patch)
    }

    /**
     * @summary Merges incoming permission interrupt fields into an existing `interrupt` part in place,
     * preserving structured `asked` details if the settled entry omitted them.
     * @param {Object} existing
     * @param {Object} incoming
     * @returns {Object}
     * @protected
     */
    mergePermissionPart(existing, incoming) {
        let prevMeta  = existing?.metadata && typeof existing.metadata === 'object' ? existing.metadata : {},
            nextMeta  = incoming?.metadata && typeof incoming.metadata === 'object' ? incoming.metadata : {},
            prevAsked = prevMeta.asked && typeof prevMeta.asked === 'object' ? prevMeta.asked : null,
            nextAsked = nextMeta.asked && typeof nextMeta.asked === 'object' ? nextMeta.asked : null,
            mergedAsk = prevAsked || nextAsked
                ? {
                    ...(prevAsked || {}),
                    ...(nextAsked || {}),
                    command : nextAsked?.command ?? prevAsked?.command ?? null,
                    details : nextAsked?.details ?? prevAsked?.details ?? null,
                    paths   : Array.isArray(nextAsked?.paths) && nextAsked.paths.length > 0
                        ? nextAsked.paths
                        : (prevAsked?.paths ?? [])
                }
                : null;

        return {
            ...existing,
            ...incoming,
            id        : existing.id ?? incoming.id,
            message   : incoming.message || existing.message,
            metadata  : {
                ...prevMeta,
                ...nextMeta,
                asked  : mergedAsk,
                options: Array.isArray(nextMeta.options) && nextMeta.options.length > 0
                    ? nextMeta.options
                    : (prevMeta.options ?? [])
            },
            resolution: incoming.resolution ?? existing.resolution ?? null,
            type      : 'interrupt'
        }
    }

    /**
     * @summary Handles AG-UI `ACTIVITY_SNAPSHOT` events for `plan`, live `permission`, and
     * `permission_resolved` updates without creating duplicate interrupt cards.
     * @param {Object} event AG-UI `ACTIVITY_SNAPSHOT` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onActivitySnapshot(event, ctx) {
        let me = this;

        if (event?.activityType === 'permission') {
            me.upsertPermissionSnapshot(event, ctx);
            return
        }

        if (event?.activityType === 'permission_resolved') {
            me.resolvePermissionSnapshot(event, ctx);
            return
        }

        if (event?.activityType !== 'plan') return;

        let run       = me.ensureActiveRun(event),
            content   = event.content && typeof event.content === 'object' ? event.content : {},
            timestamp = me.formatTimestamp(event.timestamp),
            messageId = event.messageId ?? run.lastAssistantMessageId ?? me.nextId('msg', ctx);

        me.adoptCarrierForMessage({messageId, runId: event.runId}, ctx);

        let draft = me.ensureMessageDraft({
            ctx,
            defaults: {createdAt: timestamp, role: 'assistant', status: 'streaming'},
            messageId
        });

        run.touchedMessageIds.add(draft.id);
        if (draft.status === 'streaming') run.openMessageIds.add(draft.id);
        if (draft.role === 'assistant')   run.lastAssistantMessageId = draft.id;
        me.backfillCreatedAt(draft, timestamp);

        let partId        = event.partId ?? `${draft.id}:plan:${content.planId ?? 'default'}`,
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
            this.ensureReasoningPart(event, ctx).part.text = ''
        }

        super.onReasoningMessageContent(event, ctx)
    }

    /**
     * @summary Reconciles message `createdAt` from the committed thought timestamp without
     * fabricating a start timestamp for the reasoning part.
     * @param {Object} event AG-UI `REASONING_MESSAGE_END` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onReasoningMessageEnd(event, ctx) {
        super.onReasoningMessageEnd(event, ctx);

        let partId   = event?.messageId ?? event?.reasoningId,
            existing = partId ? this.findReasoningPart(partId, ctx) : null;

        if (existing) this.backfillCreatedAt(existing.draft, this.formatTimestamp(event?.timestamp))
    }

    /**
     * @summary Marks the turn's target assistant message `'failed'` with its concrete failure
     * reason even when prior text or tool commits already moved its status to `'complete'`.
     * @param {Object} event AG-UI `RUN_ERROR` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onRunError(event, ctx) {
        let me      = this,
            endedAt = me.formatTimestamp(event?.timestamp);

        me.adoptCarrierForMessage(event, ctx);
        super.onRunError(event, ctx);

        let targetDraft = event?.messageId ? me.getDraft(event.messageId, ctx) : null;

        if (!targetDraft) return;

        if (targetDraft.status !== 'failed') {
            targetDraft.status = 'failed';
            targetDraft.dirtyFields.add('status')
        }

        me.finalizeOpenReasoningParts(targetDraft, endedAt);
        me.finalizeOpenToolCalls({draft: targetDraft, endedAt, status: 'failed'});
        me.backfillCreatedAt(targetDraft, endedAt);
        me.mergeMetadata(targetDraft, {
            ...(event?.metadata || {}),
            error: {code: event?.code ?? null, message: event?.message ?? 'Turn failed'}
        })
    }

    /**
     * @summary Adopts any reasoning carrier onto `event.messageId`, reconciles settled permission
     * interrupts against already-open live interrupt parts in place, marks cancelled turns `'stopped'`,
     * and reconciles terminal metadata and timestamps.
     * @param {Object} event AG-UI `RUN_FINISHED` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onRunFinished(event, ctx) {
        let me        = this,
            forwarded = event;

        me.adoptCarrierForMessage(event, ctx);

        if (event?.outcome?.type === 'interrupt' && Array.isArray(event.outcome.interrupts)) {
            let remaining = [];

            for (const rawInterrupt of event.outcome.interrupts) {
                let requestId = rawInterrupt?.metadata?.requestId ?? null,
                    existing  = me.findInterruptPart({ctx, partId: rawInterrupt?.id ?? null, requestId});

                if (existing) {
                    let normalized = me.createInterruptPart({ctx, item: rawInterrupt}),
                        merged     = me.mergePermissionPart(existing.draft.parts[existing.index], normalized);

                    Object.assign(me.clonePartAt(existing.draft, existing.index), merged);
                    me.backfillCreatedAt(existing.draft, me.formatTimestamp(event?.timestamp))
                } else if (event.messageId && rawInterrupt?.toolCallId) {
                    let toolOwner = me.findToolCall(rawInterrupt.toolCallId, ctx);

                    if (toolOwner && toolOwner.draft.id !== event.messageId) {
                        let target     = me.ensureMessageDraft({
                                ctx,
                                defaults : {createdAt: me.formatTimestamp(event?.timestamp), role: 'assistant', status: 'complete'},
                                messageId: event.messageId
                            }),
                            normalized = me.createInterruptPart({ctx, item: rawInterrupt});

                        target.clonedParts.add(normalized);
                        me.cloneDraftParts(target).push(normalized);
                        me.backfillCreatedAt(target, me.formatTimestamp(event?.timestamp))
                    } else {
                        remaining.push(rawInterrupt)
                    }
                } else {
                    remaining.push(rawInterrupt)
                }
            }

            if (remaining.length !== event.outcome.interrupts.length) {
                forwarded = {
                    ...event,
                    outcome: remaining.length > 0
                        ? {...event.outcome, interrupts: remaining}
                        : {type: 'success'}
                }
            }
        }

        super.onRunFinished(forwarded, ctx);

        let targetDraft = event?.messageId ? me.getDraft(event.messageId, ctx) : null;

        if (!targetDraft) return;

        me.backfillCreatedAt(targetDraft, me.formatTimestamp(event?.timestamp));

        if (event?.metadata) me.mergeMetadata(targetDraft, event.metadata);

        if (event?.outcome?.type === 'cancelled') {
            let endedAt = me.formatTimestamp(event.timestamp),
                i, part, target;

            if (targetDraft.status !== 'stopped') {
                targetDraft.status = 'stopped';
                targetDraft.dirtyFields.add('status')
            }

            for (i = 0; i < targetDraft.parts.length; i++) {
                part = targetDraft.parts[i];

                if (part?.type === 'toolCall' && openToolCallStatuses.has(part.status)) {
                    target        = me.clonePartAt(targetDraft, i);
                    target.status = 'stopped';
                    if (endedAt && target.endedAt == null) target.endedAt = endedAt
                } else if (part?.type === 'interrupt' && part.resolution == null) {
                    target            = me.clonePartAt(targetDraft, i);
                    target.resolution = {
                        outcome: 'cancelled',
                        reason : event.outcome.stopReason ?? 'cancelled',
                        ...(endedAt ? {resolvedAt: endedAt} : {}),
                        status : 'cancelled'
                    }
                }
            }

            me.mergeMetadata(targetDraft, {
                ...(event?.metadata?.cancelledBy ? {cancelledBy: event.metadata.cancelledBy} : {}),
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
            let draft  = this.ensureTextDraft(event, ctx),
                partId = event.partId ?? draft.id,
                index  = draft.parts.findIndex(item => item.type === 'text' && item.id === partId);

            if (index !== -1) this.clonePartAt(draft, index).text = ''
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

        if (event?.messageId) {
            let draft = this.getDraft(event.messageId, ctx);

            this.backfillCreatedAt(draft, this.formatTimestamp(event?.timestamp));

            if (draft && event.metadata?.interrupted === true && draft.status !== 'failed' && draft.status !== 'stopped') {
                draft.status = 'stopped';
                draft.dirtyFields.add('status')
            }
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
            this.ensureToolCallPart(event, ctx).part.args = ''
        }

        super.onToolCallArgs(event, ctx)
    }

    /**
     * @summary Reconciles `createdAt` from the committed tool timestamp without fabricating a
     * start timestamp, and maps cancelled tool calls to `'stopped'`.
     * @param {Object} event AG-UI `TOOL_CALL_RESULT` event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    onToolCallResult(event, ctx) {
        super.onToolCallResult(event, ctx);

        let existing = event?.toolCallId ? this.findToolCall(event.toolCallId, ctx) : null;

        if (!existing) return;

        if (event.status === 'stopped' || event.status === 'cancelled') {
            this.clonePartAt(existing.draft, existing.index).status = 'stopped'
        }

        this.backfillCreatedAt(existing.draft, this.formatTimestamp(event.timestamp))
    }

    /**
     * @summary Resolves an existing open permission interrupt in place when `permission_resolved`
     * or an `answerPermission` response arrives ahead of the durable transcript commit.
     * @param {Object} event AG-UI `ACTIVITY_SNAPSHOT` (`permission_resolved`) event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    resolvePermissionSnapshot(event, ctx) {
        let me        = this,
            content   = event?.content,
            requestId = content?.requestId ?? null;

        if (!requestId || !content?.resolution) return;

        let existing = me.findInterruptPart({ctx, requestId});

        if (!existing) return;

        let merged = me.mergePermissionPart(existing.draft.parts[existing.index], {
            metadata  : content.asked ? {asked: content.asked, requestId} : {requestId},
            resolution: content.resolution
        });

        Object.assign(me.clonePartAt(existing.draft, existing.index), merged)
    }

    /**
     * @summary Inserts or updates a live pending permission interrupt on the target assistant message
     * without duplicating an interrupt that already exists for the same `requestId`.
     * @param {Object} event AG-UI `ACTIVITY_SNAPSHOT` (`permission`) event
     * @param {Object} ctx   Active batch context
     * @protected
     */
    upsertPermissionSnapshot(event, ctx) {
        let me        = this,
            rawPart   = event?.content;

        if (!rawPart || typeof rawPart !== 'object') return;

        let requestId = rawPart.metadata?.requestId ?? null,
            partId    = rawPart.id ?? null,
            existing  = me.findInterruptPart({ctx, partId, requestId}),
            timestamp = me.formatTimestamp(event.timestamp);

        if (existing) {
            let current = existing.draft.parts[existing.index];

            // Never regress an already-resolved interrupt back to active from a stale poll
            if (current.resolution != null && rawPart.resolution == null) return;

            let normalized = me.createInterruptPart({ctx, item: rawPart}),
                merged     = me.mergePermissionPart(current, normalized);

            Object.assign(me.clonePartAt(existing.draft, existing.index), merged);
            return
        }

        let run       = me.ensureActiveRun(event),
            messageId = event.messageId ?? run.lastAssistantMessageId ?? me.nextId('msg', ctx);

        me.adoptCarrierForMessage({messageId, runId: event.runId}, ctx);

        let draft = me.ensureMessageDraft({
            ctx,
            defaults: {createdAt: timestamp, role: 'assistant', status: 'streaming'},
            messageId
        });

        run.touchedMessageIds.add(draft.id);
        if (draft.status === 'streaming') run.openMessageIds.add(draft.id);
        if (draft.role === 'assistant')   run.lastAssistantMessageId = draft.id;
        me.backfillCreatedAt(draft, timestamp);

        let part = me.createInterruptPart({ctx, item: rawPart});

        draft.clonedParts.add(part);
        me.cloneDraftParts(draft).push(part)
    }
}

export default Neo.setupClass(SeatEventReducer);
