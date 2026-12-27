-- Fixed search_path on the append-only trigger function (Supabase advisor function_search_path_mutable).
alter function public.audit_log_immutable() set search_path = '';
