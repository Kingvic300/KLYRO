/** The company behind Klyro, as the Corporate Affairs Commission has it. The address and contact come from build settings; left out until set. */
export const COMPANY = {
  name: 'StakeSync Limited',
  rc: '10096209',
  address: (import.meta.env.VITE_COMPANY_ADDRESS as string | undefined)?.trim() || null,
  email: (import.meta.env.VITE_CONTACT_EMAIL as string | undefined)?.trim() || null,
}
export const COMPANY_LINE = `${COMPANY.name}, RC ${COMPANY.rc}`

/** How to reach the company without opening the app, for the terms and the privacy policy. */
export const companyRows: [string, string][] = [
  ['Company', `${COMPANY.name}, registered in Nigeria with number RC ${COMPANY.rc}`],
  ...(COMPANY.address ? ([['Address', COMPANY.address]] as [string, string][]) : []),
  ...(COMPANY.email ? ([['Email', COMPANY.email]] as [string, string][]) : []),
]
