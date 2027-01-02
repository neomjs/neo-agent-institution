import MessagesStore from '../../../../../node_modules/neo.mjs/src/chat/store/Messages.mjs';
import Provider      from '../../../../../node_modules/neo.mjs/src/state/Provider.mjs';

/**
 * @summary Scoped state provider for {@link AgentOS.view.fleet.conversation.Container}.
 *
 * Hosts the single authoritative {@link Neo.chat.store.Messages} store (`stores.messages`) bound
 * directly by {@link Neo.chat.MessageList} so no second copy of conversation messages exists,
 * alongside all reactive view state (selected seat metadata, honest non-active state copy,
 * stream connection status, and history pagination flags).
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
            /**
             * Selected seat identifier (`FleetAgent.agentId`), or `null` when nothing is selected.
             * @member {String|null} agentId=null
             */
            agentId: null,
            /**
             * Selected seat display name.
             * @member {String|null} displayName=null
             */
            displayName: null,
            /**
             * Human-readable label for the selected seat's harness.
             * @member {String|null} harnessLabel=null
             */
            harnessLabel: null,
            /**
             * Durable harness type key from the selected roster record.
             * @member {String|null} harnessType=null
             */
            harnessType: null,
            /**
             * True while earlier durable transcript entries exist before the first loaded sequence.
             * @member {Boolean} hasMoreHistory=false
             */
            hasMoreHistory: false,
            /**
             * Live stream state: `'idle' | 'connecting' | 'live' | 'reconnecting' | 'error'`.
             * @member {String} liveStatus='idle'
             */
            liveStatus: 'idle',
            /**
             * True while the initial history page is loading for the selected seat.
             * @member {Boolean} loadingHistory=false
             */
            loadingHistory: false,
            /**
             * True while an older page triggered by `reachStart` is being loaded and prepended.
             * @member {Boolean} loadingOlder=false
             */
            loadingOlder: false,
            /**
             * Active ACP session identifier, or `null` when no session exists yet.
             * @member {String|null} sessionId=null
             */
            sessionId: null,
            /**
             * Human-readable session title from `session_info` or transcript listing.
             * @member {String|null} sessionTitle=null
             */
            sessionTitle: null,
            /**
             * Short badge label for the current pane state.
             * @member {String} statusBadge=''
             */
            statusBadge: '',
            /**
             * Explanation sentence describing the current non-active state.
             * @member {String} statusDetail=''
             */
            statusDetail: '',
            /**
             * Heading naming the current non-active state.
             * @member {String} statusHeadline=''
             */
            statusHeadline: '',
            /**
             * Concrete next step telling the operator what to do from this state.
             * @member {String} statusNextStep=''
             */
            statusNextStep: '',
            /**
             * Latest stream error reason, if any.
             * @member {String|null} streamError=null
             */
            streamError: null,
            /**
             * Current surface mode:
             * `'no-selection' | 'unsupported-protocol' | 'stopped' | 'no-session' | 'active' | 'error'`.
             * @member {String} viewState='no-selection'
             */
            viewState: 'no-selection',
            /* Leaf defaults for formula-owned values */
            headerBadgeLabel  : 'Select agent',
            headerSubtitle    : 'Select an agent in the Fleet roster to view its conversation.',
            headerTitle       : 'Conversation',
            isActive          : false,
            showEmptyState    : true,
            showOlderIndicator: false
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
                switch (data.viewState) {
                    case 'active':
                        if (data.liveStatus === 'live')         return 'Live';
                        if (data.liveStatus === 'reconnecting') return 'Reconnecting';
                        if (data.liveStatus === 'connecting')   return 'Connecting';
                        if (data.liveStatus === 'error')        return 'Stream paused';
                        return 'History';
                    case 'unsupported-protocol':
                        return 'No protocol';
                    case 'stopped':
                        return 'Stopped';
                    case 'no-session':
                        return data.liveStatus === 'live' ? 'Waiting · Live' : 'No session';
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

                const parts = [];

                if (data.harnessLabel) parts.push(data.harnessLabel);
                if (data.sessionTitle) parts.push(data.sessionTitle);
                else if (data.sessionId) parts.push(`Session ${data.sessionId}`);

                if (data.streamError) {
                    parts.push(data.streamError)
                }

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
             * True when the honest non-active state panel should be visible.
             * @param {Object} data
             * @returns {Boolean}
             */
            showEmptyState: data => data.viewState !== 'active',
            /**
             * True while loading an older history page above the visible scroll position.
             * @param {Object} data
             * @returns {Boolean}
             */
            showOlderIndicator: data => data.viewState === 'active' && Boolean(data.loadingOlder)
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
