import { expect, it } from 'vitest';
import { rubricPrompt } from './score';

it('tells the model a remote office is remote, even when location is only Paris', () => {
  const prompt = rubricPrompt({ targetRoles: ['Product Engineer'], skills: ['React'], languages: ['English'] } as never, [], [{
    key: 'j1', tier: 'remote',
    job: { title: 'Product Engineer', company: 'The Flex', location: 'Paris, France', remote: true, description: 'Work from anywhere.' } as never,
  }]);
  expect(prompt).toContain('Paris, France; remote: yes; location tier: remote');
});
