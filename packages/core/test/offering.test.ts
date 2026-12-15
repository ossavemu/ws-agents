import { describe, expect, it } from 'vitest'
import { NO_PRICE_NOTE, hasPrice, inventedPrices, markUnpriced, quotedPrices } from '../src/offering.ts'

// Synthetic price list, the shape of the one where a missing price was filled in.
const list = 'Servicios:\nCorte de dama: $250\nManicure: $200\nPedicure\nEnvío en la colonia: gratis\n'

describe('offering prices', () => {
  it('marks only product lines without a price', () => {
    expect(markUnpriced(list)).toBe(
      `Servicios:\nCorte de dama: $250\nManicure: $200\nPedicure ${NO_PRICE_NOTE}\nEnvío en la colonia: gratis\n`,
    )
    expect(hasPrice('Pastel: 25 mil')).toBe(true)
    expect(hasPrice('Pastel de chocolate (8 porciones)')).toBe(false)
  })

  it('reads the money a reply quotes', () => {
    expect(quotedPrices('Corte $250, tinte $1,200. Envío 30 pesos; a las 10:00.')).toEqual(['250', '1200', '30'])
  })

  it('finds prices that are not in the business data or the chat', () => {
    const source = `${list}\nCliente: ¿y el tinte?`
    expect(inventedPrices('El corte cuesta $250.', source)).toEqual([])
    expect(inventedPrices('El tinte cuesta $900.', source)).toEqual(['900'])
  })

  it('accepts order totals of listed prices', () => {
    const menu = 'Concha: $15\nOreja: $18'
    expect(inventedPrices('Son 10 conchas, $150 en total.', menu)).toEqual([])
    expect(inventedPrices('3 conchas y 2 orejas: $81.', menu)).toEqual([])
    expect(inventedPrices('Te las dejo en $140.', menu)).toEqual(['140'])
  })
})
