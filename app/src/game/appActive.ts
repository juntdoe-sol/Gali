import { AppState } from 'react-native';

/**
 * False while the app sits in the background (the home screen, another app, a hidden browser tab). Background polls
 * (messages, XP, alerts) skip their turn then and pick up again on the next one. Never used for rounds, deploys or
 * claims: a wallet approval puts the app in the background too, and those must keep going.
 */
export const appActive = () => AppState.currentState !== 'background';
