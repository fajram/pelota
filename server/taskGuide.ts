export const taskGuide =
  'When finishing a task, keep the original request intact. Use update_note with the full request followed by one short outcome on a new line. Include a verified PR link when relevant. Replace any previous outcome instead of adding a log. Then use move_note for Done or Completed if present, otherwise archive_note. Add a follow-up only if agreed.'

export const boardUpdateGuide = [
  'Keep the board current for the next agent. Check existing post-its first. Skip unchanged points. Respect pins, human corrections and headings. Only change others’ notes when clearly out of date.',
  'Use update_note on the original id for a revised decision. Use add_note only for new facts, decisions or agreed next steps. Keep each post-it to one short point (under ~200 characters).',
  taskGuide,
  'Update the board before finishing meaningful work. Leave it alone after questions or trivial changes. Keep suggestions in your reply and never record that nothing is planned.',
].join(' ')
