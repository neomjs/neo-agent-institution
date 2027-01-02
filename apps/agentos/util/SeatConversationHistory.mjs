import Base                     from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import MessagesStore            from '../../../node_modules/neo.mjs/src/chat/store/Messages.mjs';
import SeatEventReducer         from '../fleet/SeatEventReducer.mjs';
import SeatStoppedStatus        from './SeatStoppedStatus.mjs';
import SeatTranscriptTranslator from './SeatTranscriptTranslator.mjs';

/**
 * @summary Pure history-page prepending and non-active state copy helpers for
 * {@link AgentOS.view.fleet.conversation.Controller}.
 *
 * Extracted along the conversation pane's pure data/copy responsibility seam so the controller
 * stays focused on live stream lifecycle, generation fencing, and seat transitions well below
 * the 1,000-line app file budget.
 *
 * @class AgentOS.util.SeatConversationHistory
 * @extends Neo.core.Base
 */
class SeatConversationHistory extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatConversationHistory'
         * @protected
         */
        className: 'AgentOS.util.SeatConversationHistory'
    }

    /**
     * @summary Builds the honest non-active state card copy for the conversation pane.
     * @param {Object}      data
     * @param {String}      data.displayName      Resolved seat display name
     * @param {Object}      [data.extra={}]       Optional state extras (`reason`, etc.)
     * @param {String}      data.harnessLabel     Human-readable harness name
     * @param {Object|null} data.record           Selected FleetAgent record or field bag
     * @param {Object}      [data.stoppedOptions] Options forwarded to {@link AgentOS.util.SeatStoppedStatus#buildEmptyCardCopy}
     * @param {String}      data.viewState        Non-active view state key
     * @returns {{badge: String, detail: String, headline: String, nextStep: String}}
     * @static
     */
    static buildNonActiveCopy({displayName, extra={}, harnessLabel, record, stoppedOptions={}, viewState}) {
        let map = {
            error: {
                badge   : 'Conversation unavailable',
                detail  : extra.reason || 'The Fleet bridge did not answer the transcript or live stream request.',
                headline: `Could not load ${displayName}'s conversation`,
                nextStep: 'Check the Fleet connection in the top bar, then try again.'
            },
            'no-selection': {
                badge   : 'No agent selected',
                detail  : 'Choose an agent in the Fleet roster to follow what it says and does.',
                headline: 'Select a seated agent',
                nextStep: 'Next step: click any agent card in the Fleet panel to open its conversation.'
            },
            'no-session': {
                badge   : 'Waiting for session',
                detail  : 'The seat is running and connected, with no recorded or active conversation session yet.',
                headline: `${displayName} has no session yet`,
                nextStep: 'Next step: start a turn or wait for mail to wake this seat — live messages will appear here automatically.'
            },
            stopped: SeatStoppedStatus.buildEmptyCardCopy(record, stoppedOptions),
            'unsupported-protocol': {
                badge   : 'Protocol not supported',
                detail  : `This seat runs on ${harnessLabel}, which does not stream structured conversation transcripts to the cockpit.`,
                headline: `${displayName} does not speak the Agent Client Protocol`,
                nextStep: 'Next step: inspect its current status and lane in Agent detail, or seat an ACP-compatible agent from Add agent to follow turns live.'
            }
        };

        return map[viewState] ?? map['no-selection']
    }

    /**
     * @summary Translates an older transcript page in an isolated temporary store/reducer, merges
     * cross-page split turns into existing records, and inserts earlier turns at index 0 of `store`.
     * @param {Object}                         data
     * @param {Number}                         data.beforeSeq Cursor boundary separating older and newer pages
     * @param {Object[]}                       data.entries   Older durable transcript entries in ascending order
     * @param {AgentOS.fleet.SeatEventReducer} data.reducer   Primary pane reducer owning `mergeOlderRecord`
     * @param {String}                         data.seatId    Target seat identifier
     * @param {String}                         data.sessionId Target transcript session identifier
     * @param {Neo.chat.store.Messages|null}   data.store     Primary live Messages store
     * @returns {{insertedCount: Number, merged: Boolean, prepended: Boolean}}
     * @static
     */
    static prependOlderPage({beforeSeq, entries, reducer, seatId, sessionId, store}) {
        let olderTranslator = Neo.create(SeatTranscriptTranslator, {seatId, sessionId}),
            olderStore      = Neo.create(MessagesStore, {}),
            olderReducer    = Neo.create(SeatEventReducer, {store: olderStore}),
            insertedCount   = 0,
            merged          = false,
            existing, i, rec, toInsert;

        try {
            olderReducer.apply(olderTranslator.translateHistory(entries));

            if (store && olderStore.count > 0) {
                toInsert = [];

                for (i = 0; i < olderStore.count; i++) {
                    rec      = olderStore.getAt(i);
                    existing = rec ? store.get(rec.id) : null;

                    if (existing) {
                        reducer.mergeOlderRecord({beforeSeq, existing, older: rec});
                        merged = true
                    } else if (rec) {
                        toInsert.push({
                            createdAt: rec.createdAt, id    : rec.id,    metadata: rec.metadata,
                            parentId : rec.parentId,  parts : rec.parts, role    : rec.role,
                            status   : rec.status
                        })
                    }
                }

                if (toInsert.length > 0) {
                    store.insert(0, toInsert);
                    insertedCount = toInsert.length
                }
            }
        } finally {
            olderReducer.destroy();
            olderStore.destroy();
            olderTranslator.destroy()
        }

        return {
            insertedCount,
            merged,
            prepended: insertedCount > 0 || merged
        }
    }

    /**
     * @summary Reads the newest transcript page once after a live seat stops and appends any
     * newly persisted entries written at process exit (such as a cancelled permission question
     * or interrupted turn end) without clearing loaded messages, duplicating seen entries, or
     * leaking into a newer seat or restarted run.
     * @param {Object}                                     data                      Post-stop read options
     * @param {AgentOS.view.fleet.conversation.Controller} data.controller           Owning conversation controller
     * @param {Number}                                     [data.defaultPageLimit=100] Default transcript page limit
     * @param {Number}                                     data.gen                  Active generation fence token
     * @param {Object}                                     data.record               Stopped FleetAgent record
     * @returns {Promise<void>}
     * @static
     */
    static async readStoppedTail({controller, defaultPageLimit=100, gen, record}) {
        let agentId      = record?.agentId ?? null,
            bridge       = controller.getBridge(),
            isCurrent    = () => gen === controller.generation
                && !controller.isDestroyed
                && controller.activeSeatId === agentId
                && controller.isStoppedSeat(controller.component?.record ?? record),
            pageLimit    = Math.min(200, Math.max(1, Number(controller.component?.pageLimit) || defaultPageLimit)),
            sessionId    = controller.activeSessionId,
            sessionTitle = null,
            currentRecord, events, listed, newest, nextTitle, page, patch, provider, resolvedSessionId, stoppedPatch, store;

        if (!agentId || typeof bridge?.readTranscript !== 'function' || !isCurrent()) return;

        try {
            if (!sessionId && typeof bridge.listTranscripts === 'function') {
                listed = await bridge.listTranscripts({agentId});

                if (!isCurrent()) return;

                newest = listed?.sessions?.[0] ?? null;

                if (newest?.sessionId) {
                    sessionId    = newest.sessionId;
                    sessionTitle = newest.title ?? null
                }
            }

            if (!sessionId) return;

            page = await bridge.readTranscript({agentId, limit: pageLimit, sessionId});

            if (!isCurrent()) return;

            resolvedSessionId = page?.sessionId ?? sessionId;

            if (!controller.activeSessionId)      controller.activeSessionId      = resolvedSessionId;
            if (!controller.historySessionId)     controller.historySessionId     = resolvedSessionId;
            if (!controller.translator.sessionId) controller.translator.sessionId = resolvedSessionId;

            if (Array.isArray(page?.entries) && page.entries.length > 0) {
                events = controller.translator.translateHistory(page.entries);

                if (events.length > 0) {
                    controller.reducer.apply(events)
                }

                if (controller.firstLoadedSeq === null) {
                    controller.firstLoadedSeq = page.firstSeq ?? page.entries[0]?.seq ?? controller.translator.firstSeq;
                    controller.hasMoreHistory = Boolean(page.hasMore) && (controller.firstLoadedSeq ?? 0) > 1
                }
            }

            controller.reducer?.interruptOpenMessages({timestamp: controller.observedStoppedAt});

            provider      = controller.getStateProvider();
            store         = controller.getMessageStore();
            currentRecord = controller.component?.record?.agentId === agentId ? controller.component.record : record;

            if (!provider) return;

            if ((store?.count ?? 0) > 0 && provider.getData('viewState') !== 'active') {
                stoppedPatch = controller.buildStoppedPatch(currentRecord);

                if (provider.getData('starting')) stoppedPatch.starting = true;

                provider.setData({
                    ...stoppedPatch,
                    ...controller.seatIdentityPatch(currentRecord),
                    hasMoreHistory: controller.hasMoreHistory,
                    liveStatus    : 'idle',
                    loadingHistory: false,
                    loadingOlder  : false,
                    sessionId     : controller.activeSessionId,
                    sessionTitle  : controller.translator.sessionTitle ?? sessionTitle,
                    streamError   : null,
                    viewState     : 'active'
                });
                controller.refreshMessageChrome()
            } else {
                patch     = {};
                nextTitle = controller.translator.sessionTitle ?? sessionTitle;

                if (controller.activeSessionId && provider.getData('sessionId') !== controller.activeSessionId) {
                    patch.sessionId = controller.activeSessionId
                }

                if (nextTitle && provider.getData('sessionTitle') !== nextTitle) {
                    patch.sessionTitle = nextTitle
                }

                if (controller.hasMoreHistory && !provider.getData('hasMoreHistory')) {
                    patch.hasMoreHistory = true
                }

                if (Object.keys(patch).length > 0) provider.setData(patch)
            }
        } catch {
            // Best-effort post-stop tail read; already-loaded messages remain intact.
        }
    }

    /**
     * @summary Resumes live streaming for an already-loaded seat transitioning from stopped back
     * to running, keeping every loaded message on screen, checking whether the seat rotated to a
     * newer session, and opening the live stream from the committed cursor without duplicates.
     * @param {Object}                                     data                     Resume options
     * @param {AgentOS.view.fleet.conversation.Controller} data.controller          Owning conversation controller
     * @param {Number}                                     [data.defaultPageLimit=100] Default transcript page limit
     * @param {Object}                                     data.record              Running FleetAgent record
     * @returns {Promise<void>}
     * @static
     */
    static async resumeRunningSeat({controller, defaultPageLimit=100, record}) {
        let gen      = controller.advanceGeneration(),
            agentId  = record.agentId,
            bridge   = controller.getBridge(),
            provider = controller.getStateProvider(),
            listed, newest, page, pageLimit, sessionId, sessionTitle;

        controller.teardownStream();
        controller.reconnectAttempts = 0;

        provider?.setData({
            ...controller.clearStoppedPatch(),
            ...controller.seatIdentityPatch(record),
            liveStatus  : typeof bridge?.openSeatStream === 'function' ? 'connecting' : 'idle',
            loadingOlder: false,
            streamError : null
        });
        controller.refreshMessageChrome();

        sessionId = controller.activeSessionId;

        if (typeof bridge?.listTranscripts === 'function') {
            try {
                listed = await bridge.listTranscripts({agentId});

                if (gen !== controller.generation || controller.isDestroyed) return;

                newest = listed?.sessions?.[0] ?? null;

                if (newest?.sessionId && newest.sessionId !== controller.activeSessionId) {
                    sessionId                       = newest.sessionId;
                    sessionTitle                    = newest.title ?? null;
                    controller.activeSessionId      = sessionId;
                    controller.translator.sessionId = sessionId;

                    if (typeof bridge.readTranscript === 'function') {
                        pageLimit = Math.min(200, Math.max(1, Number(controller.component?.pageLimit) || defaultPageLimit));
                        page      = await bridge.readTranscript({agentId, limit: pageLimit, sessionId});

                        if (gen !== controller.generation || controller.isDestroyed) return;

                        if (Array.isArray(page?.entries) && page.entries.length > 0) {
                            controller.reducer.apply(controller.translator.translateHistory(page.entries))
                        }
                    }

                    provider?.setData({
                        sessionId,
                        ...(sessionTitle || controller.translator.sessionTitle ? {sessionTitle: controller.translator.sessionTitle ?? sessionTitle} : {})
                    })
                }
            } catch {
                if (gen !== controller.generation || controller.isDestroyed) return
            }
        }

        if (gen !== controller.generation || controller.isDestroyed) return;

        if (controller.isStoppedSeat(controller.component?.record ?? record)) {
            controller.onSelectedRecordUpdate();
            return
        }

        if (typeof bridge?.openSeatStream === 'function') {
            controller.openLiveStream({gen, seatId: agentId, sessionId})
        }
    }
}

export default Neo.setupClass(SeatConversationHistory);
