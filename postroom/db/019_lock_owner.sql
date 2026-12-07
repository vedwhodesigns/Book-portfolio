-- Who holds a post's publishing lock (the PC's or the cloud backup's run), so one can never overwrite the other's work.
alter table postroom.posts add column if not exists lock_owner text;
