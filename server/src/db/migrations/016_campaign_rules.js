const ts = (knex) => knex.client.config.client === 'pg' ? knex.fn.now() : knex.raw("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")

// Clasificación por nombre de anuncio, conjunto o campaña: "texto → servicio (y asesor, etiqueta)".
// Se cargan reglas de inicio según los nombres que usan hoy los anuncios de cada empresa (editables en Anuncios → Clasificación).
const START = [
  { match: (n) => n.startsWith('nucleopensional'), rules: [
    ['RegimenTransicion', 'Régimen de transición'], ['Transicion', 'Régimen de transición'], ['ReformaSemanas', 'Régimen de transición'], ['Reforma', 'Régimen de transición'],
    ['Traslado', 'Traslado de régimen'], ['HistoriaLaboral', 'Corrección historia laboral'], ['Sobreviviente', 'Reconocimiento pensión'], ['Invalidez', 'Reconocimiento pensión'],
  ] },
  { match: (n) => n.startsWith('abogadofiduciario'), rules: [
    ['Aporte lote', 'Aporte de lote'], ['Estructuracion', 'Estructuración de negocio'], ['Socio', 'Derecho societario'], ['Societario', 'Derecho societario'],
    ['Fiducia', 'Fiducia y patrimonio'], ['Fideicomiso', 'Fiducia y patrimonio'], ['Constructora', 'Aporte de lote'],
  ] },
  { match: (n) => n.includes('sgoabogados') || n.includes('suarezygomez'), rules: [
    ['Litigio', 'Litigios'], ['Socio', 'Derecho societario'], ['Societario', 'Derecho societario'], ['Constructora', 'Constructoras'], ['Capital', 'Protección de capital'],
  ] },
]
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '')

export async function up(knex) {
  await knex.schema.createTable('campaign_rules', (t) => {
    t.increments('id')
    t.integer('company_id').references('companies.id').onDelete('CASCADE')
    t.string('pattern').notNullable() // código corto (IMM, CD) o texto (RescateMigratorio)
    t.string('service')
    t.integer('assign_user_id').references('users.id').onDelete('SET NULL')
    t.string('tag')
    t.integer('position').defaultTo(0)
    t.timestamp('created_at').defaultTo(ts(knex))
    t.index(['company_id', 'position'])
  })
  for (const company of await knex('companies')) {
    const def = START.find((d) => d.match(norm(company.name)) || d.match(norm(company.slug)))
    if (!def) continue
    await knex('campaign_rules').insert(def.rules.map(([pattern, service], i) => ({ company_id: company.id, pattern, service, position: i })))
  }
}
export async function down(knex) { await knex.schema.dropTableIfExists('campaign_rules') }
