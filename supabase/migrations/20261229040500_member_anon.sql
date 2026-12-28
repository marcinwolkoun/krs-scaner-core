-- Funkcje konta tylko dla zalogowanych. Supabase nadaje nowym funkcjom prawo wykonania także roli anon;
-- same funkcje i tak odmawiają bez sesji, ale prawo nie jest potrzebne.
revoke execute on function public.web_member_status() from anon;
revoke execute on function public.web_member_delete_me() from anon;
