-- Open sign-up: an account exists before its email is confirmed.
ALTER TYPE "UserStatus" ADD VALUE 'UNVERIFIED';
ALTER TYPE "AuthTokenPurpose" ADD VALUE 'EMAIL_VERIFY';
