export class SecretHolder {
  #secret = 1;
  getSecret(): number {
    return this.#secret;
  }
}
