const ts = (knex) => knex.client.config.client === 'pg' ? knex.fn.now() : knex.raw("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")

// Ronda 2 de la bandeja: recordatorios ("Recordarme"), alertas de tiempo sin respuesta,
// menciones en notas internas y un buzón de avisos por usuario.
export async function up(knex) {
  await knex.schema.alterTable('conversations', (t) => {
    t.timestamp('snoozed_until') // pospuesto: se esconde de la bandeja hasta esta hora
    t.integer('snoozed_by') // quién pidió el recordatorio (sin references: SQLite recrea la tabla en alterTable)
    t.string('snooze_note', 300)
    t.timestamp('reminded_at') // llegó la hora del recordatorio: sube arriba hasta que alguien responda
    t.timestamp('last_human_at') // última respuesta escrita por una persona del equipo (no bot)
  })
  // Última respuesta humana de cada chat, tomada del historial
  await knex.raw(`update conversations set last_human_at = (select max(m.created_at) from messages m where m.conversation_id = conversations.id and m.direction = 'out' and m.sender_type = 'user')`)

  await knex.schema.alterTable('notes', (t) => { t.text('mentions') }) // JSON con los id de usuarios mencionados
  await knex.schema.alterTable('tasks', (t) => { t.timestamp('notified_at') })
  // Las tareas que ya existen no generan avisos de golpe al publicar esta versión
  await knex('tasks').update({ notified_at: ts(knex) })

  await knex.schema.createTable('notifications', (t) => {
    t.increments('id')
    t.integer('company_id').references('companies.id').onDelete('CASCADE')
    t.integer('user_id').references('users.id').onDelete('CASCADE')
    t.integer('conversation_id').references('conversations.id').onDelete('CASCADE')
    t.string('type', 30) // mention | reminder | task
    t.text('body')
    t.integer('by_user_id').references('users.id').onDelete('SET NULL')
    t.timestamp('read_at')
    t.timestamp('created_at').defaultTo(ts(knex))
    t.index(['user_id', 'read_at'])
  })
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('notifications')
  await knex.schema.alterTable('tasks', (t) => { t.dropColumn('notified_at') })
  await knex.schema.alterTable('notes', (t) => { t.dropColumn('mentions') })
  await knex.schema.alterTable('conversations', (t) => {
    for (const c of ['snoozed_until', 'snoozed_by', 'snooze_note', 'reminded_at', 'last_human_at']) t.dropColumn(c)
  })
}
