/**
 * The app's pages and the panels on each, in the order of the web app's
 * navbar. Number keys pick a page, Tab moves between its panels.
 */

export type PanelId = 'account' | 'balances' | 'send' | 'batch' | 'swap' | 'approvals' | 'revoke' | 'contacts' | 'network' | 'rpc'

export type PanelDef = { id: PanelId; title: string }

export type PageDef = { label: string; panels: [PanelDef, ...PanelDef[]] }

export const pages: [PageDef, ...PageDef[]] = [
  {
    label: 'Home',
    panels: [
      { id: 'account', title: 'Account (view-only)' },
      { id: 'balances', title: 'Balances' },
    ],
  },
  {
    label: 'Send',
    panels: [
      { id: 'send', title: 'Send' },
      { id: 'batch', title: 'Batch send' },
    ],
  },
  { label: 'Swap', panels: [{ id: 'swap', title: 'Swap' }] },
  {
    label: 'Revoke',
    panels: [
      { id: 'approvals', title: 'Approvals' },
      { id: 'revoke', title: 'Revoke by address' },
    ],
  },
  { label: 'Contacts', panels: [{ id: 'contacts', title: 'Contacts' }] },
  {
    label: 'Settings',
    panels: [
      { id: 'network', title: 'Network' },
      { id: 'rpc', title: 'RPC' },
    ],
  },
]

export const PANEL_IDS = pages.flatMap((p) => p.panels.map((panel) => panel.id))

/** Border, padding and a full 42-character address. Addresses are never truncated. */
export const PANEL_MIN_WIDTH = 46
export const PANEL_GAP = 1
/** The app's own horizontal padding, both sides. */
export const APP_PADDING = 2

/** Side-by-side panels only when each one fits a full address. Otherwise one at a time. */
export function fitsSideBySide(columns: number, panelCount: number): boolean {
  return columns >= panelCount * PANEL_MIN_WIDTH + (panelCount - 1) * PANEL_GAP + APP_PADDING
}
