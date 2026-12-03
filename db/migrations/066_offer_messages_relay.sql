-- Messages between readers about an offered book go only through the app (Ami, 3 Dec 2026): no reader
-- ever receives another reader's e-mail address. Each message has its recipient, so the owner can
-- answer in the app (/messages), and is marked read when its recipient opens the conversation.
ALTER TABLE offer_messages ADD COLUMN to_user bigint REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE offer_messages ADD COLUMN read_at timestamptz;
UPDATE offer_messages o SET to_user = m.user_id FROM my_books m WHERE m.id = o.my_book_id;
CREATE INDEX offer_messages_to_idx ON offer_messages (to_user, created_at DESC);
