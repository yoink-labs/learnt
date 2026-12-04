/** Current interpretations: observations no correction has replaced. */
const EFFECTIVE = `o.generation = COALESCE((SELECT generation FROM learning_topics WHERE topic = o.topic), 0)
  AND NOT EXISTS (SELECT 1 FROM learning_observation_edits WHERE observation_id = o.id AND dismissed = 1)`;
export const CURRENT_OBSERVATION = `${EFFECTIVE} AND NOT EXISTS (
  WITH RECURSIVE successors(id) AS (
    SELECT id FROM observations WHERE supersedes_id = o.id
    UNION ALL SELECT n.id FROM observations n JOIN successors s ON n.supersedes_id = s.id
  )
  SELECT 1 FROM successors s
  WHERE NOT EXISTS (SELECT 1 FROM learning_observation_edits WHERE observation_id = s.id AND dismissed = 1)
)`;
