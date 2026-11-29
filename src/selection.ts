import type { PersonView } from '../shared/contracts';
export interface SelectionToken { epoch: number; id: string; channel: string; serial: number }
export class SelectionGuard {
  private epoch = 0;
  private id = '';
  private serials = new Map<string, number>();
  private version = -1;
  select(id: string) { this.id = id; this.epoch++; this.serials.clear(); this.version = -1; }
  issue(channel: string): SelectionToken {
    const serial = (this.serials.get(channel) ?? 0) + 1; this.serials.set(channel, serial);
    return { epoch: this.epoch, id: this.id, channel, serial };
  }
  current(token: SelectionToken) {
    return token.epoch === this.epoch && token.id === this.id && this.serials.get(token.channel) === token.serial;
  }
  accept(token: SelectionToken, person: Pick<PersonView, 'id' | 'version'>) {
    if (!this.current(token) || person.id !== this.id || person.version < this.version) return false;
    this.version = person.version; return true;
  }
}
