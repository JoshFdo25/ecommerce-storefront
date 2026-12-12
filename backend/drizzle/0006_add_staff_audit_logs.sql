-- ==============================================================================
-- 0006: ADMINISTRATIVE AUDIT TRAIL (staff_audit_logs)
-- ==============================================================================
-- Append-only audit trail recording staff logins, failed login attempts, token
-- reuse detections, staff invitations, role/permission changes, deactivations,
-- customer bans, and order status updates.

CREATE TABLE IF NOT EXISTS public.staff_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_staff_id uuid REFERENCES public.staff_users(id) ON DELETE SET NULL,
    actor_email varchar(255),
    action varchar(100) NOT NULL,
    target_type varchar(50),
    target_id varchar(255),
    ip_address varchar(64),
    user_agent text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_staff_audit_logs_created_at
    ON public.staff_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_audit_logs_actor_staff_id
    ON public.staff_audit_logs (actor_staff_id);
CREATE INDEX IF NOT EXISTS idx_staff_audit_logs_action
    ON public.staff_audit_logs (action);

-- Enable RLS & lock down public PostgREST roles
ALTER TABLE public.staff_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.staff_audit_logs FROM anon, authenticated;

-- Append-only + admin-read grants for internal non-bypass RLS role (NO UPDATE/DELETE)
GRANT SELECT, INSERT ON TABLE public.staff_audit_logs TO storefront_rls;

DROP POLICY IF EXISTS "staff_audit_logs_admin_select" ON public.staff_audit_logs;
DROP POLICY IF EXISTS "staff_audit_logs_staff_insert" ON public.staff_audit_logs;

CREATE POLICY "staff_audit_logs_admin_select" ON public.staff_audit_logs FOR SELECT
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_admin((SELECT auth.uid()))
);

CREATE POLICY "staff_audit_logs_staff_insert" ON public.staff_audit_logs FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);
