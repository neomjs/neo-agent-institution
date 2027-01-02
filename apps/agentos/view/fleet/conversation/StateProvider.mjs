import MessagesStore from '../../../../../node_modules/neo.mjs/src/chat/store/Messages.mjs';
import Provider      from '../../../../../node_modules/neo.mjs/src/state/Provider.mjs';

/**
 * @summary Scoped state provider for {@link AgentOS.view.fleet.conversation.Container}.
 *
 * Hosts the single authoritative {@link Neo.chat.store.Messages} store (`stores.messages`) bound
 * directly by {@link Neo.chat.MessageList}, alongside reactive view state (selected seat metadata,
 * per-seat unsent composer drafts, turn/queue/permission/login states, stream connection status,
 * and history pagination flags). When mounted inside the Fleet cockpit, per-seat drafts also mirror
 * onto the cockpit provider's `conversationDrafts` map so drafts survive dock perspective switches.
 *
 * @class AgentOS.view.fleet.conversation.StateProvider
 * @extends Neo.state.Provider
 */
class StateProvider extends Provider {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.StateProvider'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.StateProvider',
        /**
         * @member {Object} data
         * @reactive
         */
        data: {
            /** @member {String|null} agentId=null */
            agentId: null,
            /** @member {Boolean} canLoadOlder=false */
            canLoadOlder: false,
            /** @member {Boolean} cancellingTurn=false */
            cancellingTurn: false,
            /** @member {String|null} composerNoticeKind=null */
            composerNoticeKind: null,
            /** @member {String} composerNoticeText='' */
            composerNoticeText: '',
            /** @member {String|null} displayName=null */
            displayName: null,
            /** @member {String} draftText='' */
            draftText: '',
            /** @member {Map<String, String>|null} drafts=null */
            drafts: null,
            /** @member {String|null} harnessLabel=null */
            harnessLabel: null,
            /** @member {String|null} harnessType=null */
            harnessType: null,
            /** @member {Boolean} hasMoreHistory=false */
            hasMoreHistory: false,
            /** @member {String} liveStatus='idle' */
            liveStatus: 'idle',
            /** @member {Boolean} loadingHistory=false */
            loadingHistory: false,
            /** @member {Boolean} loadingOlder=false */
            loadingOlder: false,
            /** @member {Boolean} needsLogin=false */
            needsLogin: false,
            /** @member {Number} pendingPermissionCount=0 */
            pendingPermissionCount: 0,
            /** @member {Number} queuedCount=0 */
            queuedCount: 0,
            /** @member {Boolean} seatStopped=false */
            seatStopped: false,
            /** @member {String|null} sessionId=null */
            sessionId: null,
            /** @member {String|null} sessionTitle=null */
            sessionTitle: null,
            /** @member {Boolean} startDisabled=false */
            startDisabled: false,
            /** @member {String|null} startError=null */
            startError: null,
            /** @member {Boolean} starting=false */
            starting: false,
            /** @member {String} statusBadge='' */
            statusBadge: '',
            /** @member {String} statusDetail='' */
            statusDetail: '',
            /** @member {String} statusHeadline='' */
            statusHeadline: '',
            /** @member {String} statusNextStep='' */
            statusNextStep: '',
            /** @member {Boolean} stoppedEndedByItself=false */
            stoppedEndedByItself: false,
            /** @member {String|null} stoppedReason=null */
            stoppedReason: null,
            /** @member {String|null} stoppedReasonTitle=null */
            stoppedReasonTitle: null,
            /** @member {String|null} stoppedSince=null */
            stoppedSince: null,
            /** @member {String|null} stoppedSinceTitle=null */
            stoppedSinceTitle: null,
            /** @member {String|null} streamError=null */
            streamError: null,
            /** @member {Boolean} turnRunning=false */
            turnRunning: false,
            /** @member {String} viewState='no-selection' */
            viewState: 'no-selection',
            /* Leaf defaults for formula-owned values */
            canSubmitComposer   : false,
            composerPlaceholder : 'Write a message…',
            composerStatusKind  : 'none',
            composerStatusText  : '',
            headerBadgeLabel    : 'Select agent',
            headerSubtitle      : 'Select an agent in the Fleet roster to view its conversation.',
            headerTitle         : 'Conversation',
            isActive            : false,
            isStopped           : false,
            showComposer        : false,
            showComposerStatus  : false,
            showEmptyState      : true,
            showJumpToQuestion  : false,
            showLoadOlderBtn    : false,
            showOlderIndicator  : false,
            showStartError      : false,
            showStoppedBar      : false,
            startButtonAriaLabel: 'Start agent',
            startButtonText     : 'Start',
            stoppedBadgeLabel   : 'Stopped',
            stoppedSummaryText  : ''
        },
        /**
         * @member {Object} formulas
         * @reactive
         */
        formulas: {
            /**
             * True when the selected ACP seat is running, authenticated, and ready to accept prompts.
             * @param {Object} data
             * @returns {Boolean}
             */
            canSubmitComposer: data => Boolean(
                data.agentId &&
                !data.isStopped &&
                !data.needsLogin &&
                (data.viewState === 'active' || data.viewState === 'no-session')
            ),
            /**
             * Contextual placeholder naming the selected seat or explaining why sending waits.
             * @param {Object} data
             * @returns {String}
             */
            composerPlaceholder: data => {
                let name = data.displayName || data.agentId || 'this agent';

                if (data.isStopped)   return `Draft saved — start ${name} to send…`;
                if (data.needsLogin)  return `Draft saved — sign in to ${name} to send…`;
                if (data.turnRunning) return `Queue a follow-up for ${name}…`;
                return `Write a message to ${name}…`
            },
            /**
             * Visual tone for the composer status strip (`none` | `info` | `queued` | `asking` | `warning` | `error`).
             * @param {Object} data
             * @returns {String}
             */
            composerStatusKind: data => {
                if (data.composerNoticeText)         return data.composerNoticeKind || 'info';
                if (data.isStopped)                  return 'warning';
                if (data.needsLogin)                 return 'warning';
                if (data.cancellingTurn)             return 'info';
                if (data.pendingPermissionCount > 0) return 'asking';
                if (data.queuedCount > 0)            return 'queued';
                if (data.turnRunning)                return 'info';
                return 'none'
            },
            /**
             * Plain-word guidance or turn/queue/permission status rendered directly above the composer.
             * @param {Object} data
             * @returns {String}
             */
            composerStatusText: data => {
                let name = data.displayName || data.agentId || 'This seat';

                if (data.composerNoticeText) return data.composerNoticeText;

                if (data.isStopped) {
                    return data.showStoppedBar
                        ? `${name} is stopped — start ${name} above to send. Your draft is saved.`
                        : `${name} is stopped — start ${name} from the Fleet roster to send. Your draft is saved.`
                }

                if (data.needsLogin) {
                    return `${name} is waiting for sign-in — sign in to ${name} before sending. Your draft is saved.`
                }

                if (data.cancellingTurn) return 'Stopping current turn…';

                if (data.pendingPermissionCount > 0) {
                    let count  = data.pendingPermissionCount,
                        queued = data.queuedCount > 0
                            ? ` (${data.queuedCount} queued)`
                            : '';

                    return count === 1
                        ? `Permission question waiting${queued} — review the details above before answering.`
                        : `${count} permission questions waiting${queued} — review the details above before answering.`
                }

                if (data.queuedCount > 0) {
                    let ahead = data.queuedCount;

                    return ahead === 1
                        ? '1 prompt queued — it will run automatically when the current turn ends.'
                        : `${ahead} prompts queued — they will run in order when the current turn ends.`
                }

                if (data.turnRunning) {
                    return 'Turn in progress — press Stop to cancel it, or write a follow-up to queue.'
                }

                return ''
            },
            /**
             * Concise live/state pill text in the pane header.
             * @param {Object} data
             * @returns {String}
             */
            headerBadgeLabel: data => {
                if (data.isStopped) {
                    return data.stoppedEndedByItself ? 'Ended by itself' : 'Stopped'
                }

                if (data.pendingPermissionCount > 0 && (data.viewState === 'active' || data.viewState === 'no-session')) {
                    let asking = data.pendingPermissionCount === 1 ? 'Asking' : `Asking (${data.pendingPermissionCount})`;

                    return data.queuedCount > 0 ? `${asking} · ${data.queuedCount} queued` : asking
                }

                if (data.needsLogin && (data.viewState === 'active' || data.viewState === 'no-session')) {
                    return 'Sign-in needed'
                }

                if (data.cancellingTurn && (data.viewState === 'active' || data.viewState === 'no-session')) {
                    return 'Stopping…'
                }

                switch (data.viewState) {
                    case 'active':
                        if (data.queuedCount > 0)               return `Queued (${data.queuedCount})`;
                        if (data.liveStatus === 'live')         return 'Live';
                        if (data.liveStatus === 'reconnecting') return 'Reconnecting';
                        if (data.liveStatus === 'connecting')   return 'Connecting';
                        if (data.liveStatus === 'replaced')     return 'Replaced';
                        if (data.liveStatus === 'error')        return 'Stream paused';
                        return 'History';
                    case 'unsupported-protocol':
                        return 'No protocol';
                    case 'no-session':
                        if (data.liveStatus === 'live')         return 'Waiting · Live';
                        if (data.liveStatus === 'reconnecting') return 'Reconnecting';
                        if (data.liveStatus === 'replaced')     return 'Replaced';
                        return 'No session';
                    case 'error':
                        return 'Unavailable';
                    default:
                        return 'No agent'
                }
            },
            /**
             * Concise contextual subtitle line beside the pane title.
             * @param {Object} data
             * @returns {String}
             */
            headerSubtitle: data => {
                if (data.viewState === 'no-selection') {
                    return 'Select an agent in the Fleet roster to follow what it says and does.'
                }

                let parts = [];

                if (data.harnessLabel) parts.push(data.harnessLabel);
                if (data.sessionTitle) parts.push(data.sessionTitle);
                else if (data.sessionId) parts.push(`Session ${data.sessionId}`);
                if (data.streamError) parts.push(data.streamError);

                return parts.join(' · ')
            },
            /**
             * Primary heading naming the selected seat when present.
             * @param {Object} data
             * @returns {String}
             */
            headerTitle: data => data.displayName ? `${data.displayName} · Conversation` : 'Conversation',
            /**
             * True when the message list should be visible.
             * @param {Object} data
             * @returns {Boolean}
             */
            isActive: data => data.viewState === 'active',
            /**
             * Single authoritative answer to whether the selected seat is stopped across both
             * stopped-with-history (`viewState === 'active' && seatStopped`) and stopped-without-history
             * (`viewState === 'stopped'`).
             * @param {Object} data
             * @returns {Boolean}
             */
            isStopped: data => data.viewState === 'stopped' || Boolean(data.seatStopped),
            /**
             * True when the composer should render (active, no-session, stopped, or error ACP seat).
             * @param {Object} data
             * @returns {Boolean}
             */
            showComposer: data => Boolean(
                data.agentId &&
                data.viewState !== 'no-selection' &&
                data.viewState !== 'unsupported-protocol'
            ),
            /**
             * True when the composer status / guidance banner has content to display.
             * @param {Object} data
             * @returns {Boolean}
             */
            showComposerStatus: data => Boolean(
                data.agentId &&
                data.viewState !== 'no-selection' &&
                data.viewState !== 'unsupported-protocol' &&
                data.composerStatusText
            ),
            /**
             * True when the honest non-active state panel should be visible.
             * @param {Object} data
             * @returns {Boolean}
             */
            showEmptyState: data => data.viewState !== 'active',
            /**
             * True when a quick "Jump to question" button should show alongside the status bar.
             * @param {Object} data
             * @returns {Boolean}
             */
            showJumpToQuestion: data => Boolean(data.viewState === 'active' && !data.isStopped && data.pendingPermissionCount > 0),
            /**
             * True when an explicit load-earlier action should surface above a multi-page split turn.
             * @param {Object} data
             * @returns {Boolean}
             */
            showLoadOlderBtn: data => data.viewState === 'active' && Boolean(data.canLoadOlder) && Boolean(data.hasMoreHistory) && !data.loadingOlder,
            /**
             * True while loading an older history page above the visible scroll position.
             * @param {Object} data
             * @returns {Boolean}
             */
            showOlderIndicator: data => data.viewState === 'active' && Boolean(data.loadingOlder),
            /**
             * True when an honest Start refusal or failure message should appear in the stopped bar.
             * @param {Object} data
             * @returns {Boolean}
             */
            showStartError: data => data.viewState === 'active' && Boolean(data.isStopped) && Boolean(data.startError),
            /**
             * True when a stopped seat's recorded history is visible and the compact stopped bar stands above it.
             * @param {Object} data
             * @returns {Boolean}
             */
            showStoppedBar: data => data.viewState === 'active' && Boolean(data.isStopped),
            /**
             * Accessible name for the stopped bar's Start button.
             * @param {Object} data
             * @returns {String}
             */
            startButtonAriaLabel: data => {
                let name = data.displayName || data.agentId || 'agent';

                return data.starting ? `Starting ${name}` : `Start ${name}`
            },
            /**
             * Visible label for the stopped bar's Start button.
             * @param {Object} data
             * @returns {String}
             */
            startButtonText: data => data.starting ? 'Starting…' : 'Start',
            /**
             * Badge wording for the stopped bar (`'Stopped'` or `'Ended by itself'`).
             * @param {Object} data
             * @returns {String}
             */
            stoppedBadgeLabel: data => data.stoppedEndedByItself ? 'Ended by itself' : 'Stopped',
            /**
             * Compact one-line summary naming the seat, since when it has been off, and why if known.
             * @param {Object} data
             * @returns {String}
             */
            stoppedSummaryText: data => {
                let name  = data.displayName || data.agentId || 'This seat',
                    parts = [name];

                if (data.stoppedSince)  parts.push(data.stoppedSince);
                if (data.stoppedReason) parts.push(data.stoppedReason);

                return parts.join(' · ')
            }
        },
        /**
         * @member {Object} stores
         * @reactive
         */
        stores: {
            messages: {
                module: MessagesStore
            }
        }
    }

    /**
     * @summary Clears the saved unsent draft for `seatId`.
     * @param {String|null} seatId
     */
    clearDraft(seatId) {
        this.setDraft(seatId, '')
    }

    /**
     * @summary Returns the saved unsent draft text for `seatId` (empty string when none).
     * @param {String|null} seatId
     * @returns {String}
     */
    getDraft(seatId) {
        if (!seatId) return '';

        let map = this.resolveDraftsMap(false);

        return map?.get(seatId) ?? ''
    }

    /**
     * @summary Resolves the backing per-seat draft `Map`, preferring the cockpit provider's shared
     * `conversationDrafts` map when mounted inside the cockpit so drafts survive dock rematerialization.
     * @param {Boolean} [create=false]
     * @returns {Map<String, String>|null}
     * @protected
     */
    resolveDraftsMap(create=false) {
        let me     = this,
            parent = me.getParent?.();

        for (let current = parent; current; current = current.getParent?.()) {
            if (current.hasDataProperty?.('conversationDrafts') || current.getData?.('conversationDrafts') !== undefined) {
                let shared = current.getData('conversationDrafts');

                if (shared instanceof Map) return shared;

                if (create) {
                    shared = new Map();
                    current.setData('conversationDrafts', shared);
                    return shared
                }

                return null
            }
        }

        let local = me.getData('drafts');

        if (local instanceof Map) return local;

        if (create) {
            local = new Map();
            me.setData('drafts', local);
            return local
        }

        return null
    }

    /**
     * @summary Saves or clears the unsent composer draft for `seatId` inside `StateProvider` and
     * keeps the reactive `draftText` leaf synchronized when `seatId` is the active seat.
     * @param {String|null} seatId
     * @param {String}      text
     */
    setDraft(seatId, text) {
        if (!seatId) return;

        let me      = this,
            nextVal = typeof text === 'string' ? text : '',
            map     = me.resolveDraftsMap(true);

        if (nextVal.length > 0) {
            map.set(seatId, nextVal)
        } else {
            map.delete(seatId)
        }

        let patch = {drafts: new Map(map)};

        if (me.getData('agentId') === seatId) {
            patch.draftText = nextVal
        }

        me.setData(patch)
    }
}

export default Neo.setupClass(StateProvider);
