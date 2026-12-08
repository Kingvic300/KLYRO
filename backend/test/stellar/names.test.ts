import { describe, expect, it } from 'vitest'
import { namesMatch } from '../../src/service/stellar/names'

describe('namesMatch', () => {
  it.each([
    ['Victor King Okafor', 'OKAFOR VICTOR'],
    ['Victor King Okafor', 'OKAFOR VICTOR K.'],
    ['Ada Obi', 'OBI ADA'],
    ['Adébáyọ̀ Ogunlesi', 'OGUNLESI ADEBAYO'],
    ['Chukwuemeka A. Eze', 'EZE CHUKWUEMEKA AUGUSTINE'],
    ['Ngozi Okonjo-Iweala', 'OKONJO IWEALA NGOZI'],
  ])('%s ~ %s', (a, b) => expect(namesMatch(a, b)).toBe(true))
  it.each([
    ['John Doe', 'JANE DOE'],
    ['Ada Obi', 'CHIDI OKEKE'],
    ['Victor King Okafor', 'VICTOR ADAMU'],
    ['Ada', 'ADA OBI LTD'],
    ['', 'ADA OBI'],
  ])('%s !~ %s', (a, b) => expect(namesMatch(a, b)).toBe(false))
})
