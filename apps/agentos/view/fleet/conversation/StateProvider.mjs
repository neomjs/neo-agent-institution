import MessagesStore from '../../../../../node_modules/neo.mjs/src/chat/store/Messages.mjs';
import Provider      from '../../../../../node_modules/neo.mjs/src/state/Provider.mjs';

/**
 * @summary Scoped state provider for {@link AgentOS.view.fleet.conversation.Container}.
 *
 * Hosts the single authoritative {@link Neo.chat.store.Messages} store (`stores.messages`) bound
 * directly by {@link Neo.chat.MessageList}, alongside reactive view state (selected seat metadata,
 * non-active state copy, stream connection status, and history pagination flags).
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
            /** @member {String|null} displayName=null */
            displayName: null,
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
            /** @member {String} viewState='no-selection' */
            viewState: 'no-selection',
            /* Leaf defaults for formula-owned values */
            headerBadgeLabel    : 'Select agent',
            headerSubtitle      : 'Select an agent in the Fleet roster to view its conversation.',
            headerTitle         : 'Conversation',
            isActive            : false,
            isStopped           : false,
            showEmptyState      : true,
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
             * Concise live/state pill text in the pane header.
             * @param {Object} data
             * @returns {String}
             */
            headerBadgeLabel: data => {
                if (data.isStopped) {
                    return data.stoppedEndedByItself ? 'Ended by itself' : 'Stopped'
                }

                switch (data.viewState) {
                    case 'active':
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
             * True when the honest non-active state panel should be visible.
             * @param {Object} data
             * @returns {Boolean}
             */
            showEmptyState: data => data.viewState !== 'active',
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
}

export default Neo.setupClass(StateProvider);
