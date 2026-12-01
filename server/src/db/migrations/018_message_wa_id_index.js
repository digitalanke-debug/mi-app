// Búsqueda rápida de mensajes por su id de WhatsApp (estados de entrega y respuestas enviadas desde el celular)
export async function up(knex) {
  await knex.schema.alterTable('messages', (t) => { t.index(['wa_message_id'], 'messages_wa_message_id_idx') })
}
export async function down(knex) {
  await knex.schema.alterTable('messages', (t) => { t.dropIndex(['wa_message_id'], 'messages_wa_message_id_idx') })
}
