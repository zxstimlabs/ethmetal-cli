/**
 * The app's pages and the panels on each: the wallets first, then the web
 * app's pages in the order of its navbar. Number keys pick a page, Tab moves
 * between its panels.
 */

export type PanelId = 'portfolio' | 'wallets' | 'price' | 'chart' | 'account' | 'balances' | 'send' | 'batch' | 'swap' | 'approvals' | 'revoke' | 'contacts' | 'network' | 'rpc'

export type PanelDef = { id: PanelId; title: string }

export type PageDef = {
  label: string
  panels: [PanelDef, ...PanelDef[]]
  /** The columns each panel needs beside another, when it's more than a full address. */
  panelWidth?: number
  /** Its panels act as the account, so the header says when none is set. */
  needsAccount?: boolean
}

export const pages: [PageDef, ...PageDef[]] = [
  {
    label: 'Portfolio',
    // An asset, its amount, value and share on one line.
    panelWidth: 56,
    panels: [
      { id: 'portfolio', title: 'Portfolio' },
      { id: 'wallets', title: 'Wallets' },
    ],
  },
  {
    label: 'Account',
    needsAccount: true,
    panels: [
      { id: 'account', title: 'Account (view-only)' },
      { id: 'balances', title: 'Balances' },
    ],
  },
  {
    label: 'Send',
    needsAccount: true,
    panels: [
      { id: 'send', title: 'Send' },
      { id: 'batch', title: 'Batch send' },
    ],
  },
  { label: 'Swap', needsAccount: true, panels: [{ id: 'swap', title: 'Swap' }] },
  {
    label: 'Revoke',
    needsAccount: true,
    panels: [
      { id: 'approvals', title: 'Approvals' },
      { id: 'revoke', title: 'Revoke by address' },
    ],
  },
  { label: 'Contacts', panels: [{ id: 'contacts', title: 'Contacts' }] },
  {
    label: 'Price',
    panelWidth: 60,
    panels: [
      { id: 'price', title: 'ETH price' },
      { id: 'chart', title: 'Chart' },
    ],
  },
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
/** A panel's border and padding, both sides. */
export const PANEL_CHROME = 4
/** The app's own horizontal padding, both sides. */
export const APP_PADDING = 2

/** Side-by-side panels only when each one fits its content, a full address at least. Otherwise one at a time. */
export function fitsSideBySide(columns: number, panelCount: number, panelWidth = PANEL_MIN_WIDTH): boolean {
  return columns >= panelCount * panelWidth + (panelCount - 1) * PANEL_GAP + APP_PADDING
}
