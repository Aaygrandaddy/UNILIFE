-- Live campus: signed-in players share their position on the private "campus" Realtime channel.
-- Only authenticated players may listen or send; anonymous visitors cannot join.
create policy "players listen on the campus channel" on realtime.messages
  for select to authenticated using ((select realtime.topic()) = 'campus');
create policy "players send on the campus channel" on realtime.messages
  for insert to authenticated with check ((select realtime.topic()) = 'campus');
