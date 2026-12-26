/** The shape shared by the privacy policy (lib/privacy.ts) and the terms (lib/terms.ts). */
export type Block = string | { list: string[] } | { rows: [string, string][] }
export interface LegalSection {
  id: string
  title: string
  body: Block[]
  /** Shows the service provider cards after the text. */
  providers?: boolean
}
export interface LegalDoc {
  title: string
  updated: string
  intro: string
  /** The few points people come for, at the top. */
  short: [string, string][]
  sections: LegalSection[]
}
