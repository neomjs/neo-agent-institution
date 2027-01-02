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
            /** @member {String|null} sessionId=null */
            sessionId: null,
            /** @member {String|null} sessionTitle=null */
            sessionTitle: null,
            /** @member {String} statusBadge='' */
            statusBadge: '',
            /** @member {String} statusDetail='' */
            statusDetail: '',
            /** @member {String} statusHeadline='' */
            statusHeadline: '',
            /** @member {String} statusNextStep='' */
            statusNextStep: '',
            /** @member {String|null} streamError=null */
            streamError: null,
            /** @member {String} viewState='no-selection' */
            viewState: 'no-selection',
            /* Leaf defaults for formula-owned values */
            headerBadgeLabel  : 'Select agent',
            headerSubtitle    : 'Select an agent in the Fleet roster to view its conversation.',
            headerTitle       : 'Conversation',
            isActive          : false,
            showEmptyState    : true,
            showLoadOlderBtn  : false,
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
                        if (data.liveStatus === 'replaced')     return 'Replaced';
                        if (data.liveStatus === 'error')        return 'Stream paused';
                        return 'History';
                    case 'unsupported-protocol':
                        return 'No protocol';
                    case 'stopped':
                        return 'Stopped';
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
