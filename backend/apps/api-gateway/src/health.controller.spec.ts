import { HealthController } from './health.controller';

describe('HealthController', () => {
  it('reports the gateway process is up', () => {
    expect(new HealthController().check()).toEqual({ status: 'ok' });
  });
});
