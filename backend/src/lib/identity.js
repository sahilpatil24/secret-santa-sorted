// Account removal at the identity provider.
import { CognitoIdentityProviderClient, AdminDeleteUserCommand } from '@aws-sdk/client-cognito-identity-provider';

export function createCognitoIdentity({ userPoolId, client = new CognitoIdentityProviderClient({}) } = {}) {
  if (!userPoolId) throw new Error('USER_POOL_ID is not set');
  return {
    async deleteUser(username) {
      try {
        await client.send(new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: username }));
      } catch (e) {
        if (e.name !== 'UserNotFoundException') throw e; // already gone is fine
      }
    },
  };
}

export const createLocalIdentity = () => ({ async deleteUser() {} });
