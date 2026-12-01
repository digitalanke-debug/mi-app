const ts = (knex) => knex.client.config.client === 'pg' ? knex.fn.now() : knex.raw("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")

// Agenda de citas con abogados (horarios, bloqueos y citas) y sincronización de "leído" con WhatsApp
export async function up(knex) {
  await knex.schema.alterTable('conversations', (t) => { t.timestamp('read_synced_at') }) // hasta cuándo se marcó leído en WhatsApp

  await knex.schema.createTable('lawyers', (t) => {
    t.increments('id')
    t.integer('company_id').references('companies.id').onDelete('CASCADE')
    t.string('name').notNullable()
    t.string('title') // especialidad, p. ej. "Derecho pensional"
    t.string('color').defaultTo('#0f766e')
    t.integer('user_id').references('users.id').onDelete('SET NULL') // si el abogado también usa el CRM, recibe avisos
    t.integer('slot_minutes').defaultTo(60)
    t.boolean('active').defaultTo(true)
    t.timestamp('created_at').defaultTo(ts(knex))
    t.index(['company_id'])
  })
  // Horario disponible para citas: uno o varios tramos por día de la semana (0 = domingo)
  await knex.schema.createTable('lawyer_hours', (t) => {
    t.increments('id')
    t.integer('lawyer_id').references('lawyers.id').onDelete('CASCADE')
    t.integer('weekday').notNullable()
    t.string('start', 5).notNullable() // "08:00"
    t.string('end', 5).notNullable() // "12:00"
    t.index(['lawyer_id'])
  })
  // Bloqueos de agenda (vacaciones, audiencias, festivos). lawyer_id vacío = toda la firma
  await knex.schema.createTable('calendar_blocks', (t) => {
    t.increments('id')
    t.integer('company_id').references('companies.id').onDelete('CASCADE')
    t.integer('lawyer_id').references('lawyers.id').onDelete('CASCADE')
    t.timestamp('starts_at').notNullable()
    t.timestamp('ends_at').notNullable()
    t.string('reason')
    t.integer('created_by').references('users.id').onDelete('SET NULL')
    t.timestamp('created_at').defaultTo(ts(knex))
    t.index(['company_id', 'starts_at'])
  })
  await knex.schema.createTable('appointments', (t) => {
    t.increments('id')
    t.integer('company_id').references('companies.id').onDelete('CASCADE')
    t.integer('lawyer_id').references('lawyers.id').onDelete('SET NULL')
    t.integer('contact_id').references('contacts.id').onDelete('SET NULL')
    t.integer('conversation_id').references('conversations.id').onDelete('SET NULL')
    t.timestamp('starts_at').notNullable()
    t.timestamp('ends_at').notNullable()
    t.string('service')
    t.string('mode').defaultTo('presencial') // presencial | virtual | llamada
    t.string('location') // dirección o enlace de la reunión
    t.text('notes')
    t.string('status').defaultTo('agendada') // agendada | confirmada | realizada | no_asistio | cancelada
    t.boolean('remind_client').defaultTo(false)
    t.timestamp('client_reminded_at')
    t.timestamp('team_reminded_at')
    t.integer('created_by').references('users.id').onDelete('SET NULL')
    t.timestamp('created_at').defaultTo(ts(knex))
    t.timestamp('updated_at').defaultTo(ts(knex))
    t.index(['company_id', 'starts_at'])
    t.index(['lawyer_id', 'starts_at'])
    t.index(['contact_id'])
  })
}

export async function down(knex) {
  for (const t of ['appointments', 'calendar_blocks', 'lawyer_hours', 'lawyers']) await knex.schema.dropTableIfExists(t)
  await knex.schema.alterTable('conversations', (t) => { t.dropColumn('read_synced_at') })
}
