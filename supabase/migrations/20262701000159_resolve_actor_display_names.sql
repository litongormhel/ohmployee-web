-- Resolve actor display names for approval/rollback queues.
-- Covers active/archived users_profile rows (matched by profile id OR auth_user_id)
-- and historical display-name snapshots for accounts whose auth identity was
-- later rotated or deleted (e.g. legacy Super Admin rollback actors).

CREATE OR REPLACE FUNCTION public.fn_resolve_actor_display_names(p_ids uuid[])
RETURNS TABLE (input_id uuid, display_name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $func$
  WITH input AS (
    SELECT DISTINCT t.uid AS uid
    FROM unnest(p_ids) AS t(uid)
    WHERE t.uid IS NOT NULL
  ),
  profile_names AS (
    SELECT DISTINCT ON (i.uid)
      i.uid,
      COALESCE(
        NULLIF(BTRIM(up.full_name), ''),
        NULLIF(
          BTRIM(
            CONCAT_WS(
              ', ',
              NULLIF(BTRIM(up.last_name), ''),
              NULLIF(BTRIM(up.first_name), '')
            )
          ),
          ', '
        ),
        NULLIF(BTRIM(up.email), '')
      ) AS display_name
    FROM input i
    JOIN public.users_profile up
      ON up.id = i.uid OR up.auth_user_id = i.uid
    WHERE COALESCE(
      NULLIF(BTRIM(up.full_name), ''),
      NULLIF(BTRIM(up.last_name), ''),
      NULLIF(BTRIM(up.first_name), ''),
      NULLIF(BTRIM(up.email), '')
    ) IS NOT NULL
    ORDER BY i.uid,
      CASE WHEN up.auth_user_id = i.uid THEN 0 ELSE 1 END,
      up.id
  ),
  historical_names AS (
    SELECT DISTINCT ON (i.uid)
      i.uid,
      h.display_name
    FROM input i
    JOIN LATERAL (
      SELECT src.display_name, src.prio, src.seen_at
      FROM (
        SELECT NULLIF(BTRIM(r.actor_name), '') AS display_name, 1 AS prio, r.created_at AS seen_at
        FROM public.role_permission_audit_logs r
        WHERE r.changed_by = i.uid
          AND NULLIF(BTRIM(r.actor_name), '') IS NOT NULL
        UNION ALL
        SELECT NULLIF(BTRIM(a.actor_name), '') AS display_name, 2 AS prio, a.created_at AS seen_at
        FROM public.activity_log a
        WHERE a.actor_id = i.uid
          AND NULLIF(BTRIM(a.actor_name), '') IS NOT NULL
        UNION ALL
        SELECT NULLIF(BTRIM(m.actor_name), '') AS display_name, 3 AS prio, m.created_at AS seen_at
        FROM public.applicant_movement_request_history m
        WHERE m.actor_id = i.uid
          AND NULLIF(BTRIM(m.actor_name), '') IS NOT NULL
        UNION ALL
        SELECT NULLIF(BTRIM(c.actor_name), '') AS display_name, 4 AS prio, c.created_at AS seen_at
        FROM public.coverage_request_history c
        WHERE c.actor_id = i.uid
          AND NULLIF(BTRIM(c.actor_name), '') IS NOT NULL
        UNION ALL
        SELECT NULLIF(BTRIM(g.actor_name), '') AS display_name, 5 AS prio, g.created_at AS seen_at
        FROM public.account_group_transfer_request_history g
        WHERE g.actor_id = i.uid
          AND NULLIF(BTRIM(g.actor_name), '') IS NOT NULL
      ) src
      ORDER BY src.prio ASC, src.seen_at DESC NULLS LAST
      LIMIT 1
    ) h ON true
    ORDER BY i.uid
  )
  SELECT
    i.uid AS input_id,
    COALESCE(p.display_name, h.display_name) AS display_name
  FROM input i
  LEFT JOIN profile_names p ON p.uid = i.uid
  LEFT JOIN historical_names h ON h.uid = i.uid
  WHERE COALESCE(p.display_name, h.display_name) IS NOT NULL;
$func$;

REVOKE ALL ON FUNCTION public.fn_resolve_actor_display_names(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_resolve_actor_display_names(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.fn_resolve_actor_display_names(uuid[]) IS
  'Batch actor-id → display-name resolver for approvals; includes historical names for deleted/rotated auth identities.';
