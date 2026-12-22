import { eq, or } from 'drizzle-orm';
import { messages } from '../db/schema';

export function messageIdentityMatch(serverId: string) {
  return or(eq(messages.id, serverId), eq(messages.server_id, serverId));
}
