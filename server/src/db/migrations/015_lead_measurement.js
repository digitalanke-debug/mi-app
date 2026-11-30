const ts = (knex) => knex.client.config.client === 'pg' ? knex.fn.now() : knex.raw("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")

// Medición Meta vs WhatsApp: cuántas conversaciones que reporta (y cobra) Meta llegan de verdad al WhatsApp.
// Nota: en SQLite no se usa references() al agregar columnas (knex rehace la tabla y borraría filas hijas en cascada).
export async function up(knex) {
  await knex.schema.alterTable('companies', (t) => {
    t.string('ad_timezone') // zona horaria de la cuenta publicitaria de Meta (los días se cuentan igual que Meta)
    t.integer('measure_inactivity_days').defaultTo(7) // días sin escribir para que Meta cuente una conversación nueva
  })
  await knex.schema.alterTable('whatsapp_instances', (t) => { t.timestamp('first_connected_at') })
  // Primera conexión aproximada de los números que ya existen: el momento en que se crearon (el QR se escanea enseguida)
  await knex('whatsapp_instances').whereNull('first_connected_at').where((b) => b.whereNotNull('connected_at').orWhere('status', 'connected')).update({ first_connected_at: knex.ref('created_at') })
  // Historial de conexión de cada número, para no comparar días en que estuvo desconectado
  await knex.schema.createTable('whatsapp_instance_events', (t) => {
    t.increments('id')
    t.integer('instance_id').references('whatsapp_instances.id').onDelete('CASCADE')
    t.string('status').notNullable()
    t.timestamp('at').defaultTo(ts(knex))
    t.index(['instance_id', 'at'])
  })
  await knex.schema.alterTable('ad_referrals', (t) => {
    t.string('origin').defaultTo('customer') // customer: en el mensaje del cliente · greeting: en el saludo automático del anuncio
    t.string('phone') // para unir el saludo con el cliente cuando aún no existe el contacto
    t.string('wa_jid')
    t.timestamp('used_at')
  })
  await knex.schema.alterTable('ad_insights', (t) => { t.integer('new_contacts').defaultTo(0) })
  // Catálogo de anuncios: nombre del anuncio, conjunto y campaña a partir del ID que trae la tarjeta
  await knex.schema.createTable('meta_ads', (t) => {
    t.increments('id')
    t.integer('company_id').references('companies.id').onDelete('CASCADE')
    t.string('ad_id').notNullable()
    t.string('ad_name', 500); t.string('adset_name', 500); t.string('campaign_name', 500); t.string('campaign_id')
    t.string('error', 500)
    t.timestamp('fetched_at').defaultTo(ts(knex))
    t.unique(['company_id', 'ad_id'])
  })
}
export async function down(knex) {
  await knex.schema.dropTableIfExists('meta_ads')
  await knex.schema.dropTableIfExists('whatsapp_instance_events')
  await knex.schema.alterTable('ad_insights', (t) => { t.dropColumn('new_contacts') })
  await knex.schema.alterTable('ad_referrals', (t) => { t.dropColumn('origin'); t.dropColumn('phone'); t.dropColumn('wa_jid'); t.dropColumn('used_at') })
  await knex.schema.alterTable('whatsapp_instances', (t) => { t.dropColumn('first_connected_at') })
  await knex.schema.alterTable('companies', (t) => { t.dropColumn('ad_timezone'); t.dropColumn('measure_inactivity_days') })
}
