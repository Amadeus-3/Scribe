import { UserFacingError } from '../domain/user-facing-error';

/** A file we refuse, with a message the person uploading it can act on. */
export class MediaUploadValidationError extends UserFacingError {
  constructor(message: string) {
    super(message);
    this.name = 'MediaUploadValidationError';
  }
}
