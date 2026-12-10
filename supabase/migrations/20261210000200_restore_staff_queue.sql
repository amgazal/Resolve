create or replace view ticket_queue with (security_invoker = true) as
  select t.id, t.org_id, t.reference, t.subject, t.priority, t.status,
         t.created_at, t.resolved_at, t.session_id, t.user_note,
         t.requester_id, t.assignee_id,
         coalesce(req.full_name, 'Unknown') as requester_name,
         asg.full_name as assignee_name,
         c.label as category_label, c.short_label as category_short,
         d.short_label as diagnosis_label,
         s.device, s.operating_system, s.description,
         greatest(t.created_at, t.resolved_at,
           (select max(m.created_at) from ticket_messages m where m.ticket_id = t.id)) as activity_at
    from tickets t
    left join users req on req.id = t.requester_id
    left join users asg on asg.id = t.assignee_id
    left join diagnostic_categories c on c.id = t.category_id
    left join diagnoses d on d.id = t.diagnosis_id
    left join diagnostic_sessions s on s.id = t.session_id where private.is_staff();
