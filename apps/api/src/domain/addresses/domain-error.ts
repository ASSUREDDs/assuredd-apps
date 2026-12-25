import { DomainError } from '@domain/shared/domain-error';

export class AddressSearchUnavailableError extends DomainError {
    constructor() {
        super('ROUTING_UNAVAILABLE', 'Address search is unavailable');
    }
}
