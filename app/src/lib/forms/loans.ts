import { addMonths } from '../dates';
import { monthlyInterest, type Loan } from '../domain/loans';
import { FormParser, type ParseResultWithValues } from './fields';

export function parseLoan(form: FormData): ParseResultWithValues<Loan> {
	const fields = new FormParser<Loan>(form);
	const bank = fields.text('bank', { max: 120 });
	const principal = fields.money('principal', { min: 1 });
	const payment = fields.money('payment', { min: 1 });
	const annualRate = fields.number('annualRate', { max: 100 });
	const disbursementDate = fields.date('disbursementDate');
	const fixedUntilDate = fields.date('fixedUntilDate');
	const leadMonths = fields.number('leadMonths', { integer: true, min: 1, max: 36 });
	const replacesLoanId = fields.optionalText('replacesLoanId', 64);
	const settledDate = fields.date('settledDate', { required: false });
	if (
		disbursementDate &&
		fixedUntilDate &&
		(fixedUntilDate <= disbursementDate || fixedUntilDate > addMonths(disbursementDate, 1200))
	) {
		fields.fail(
			'fixedUntilDate',
			'Die Zinsbindung muss nach der Auszahlung enden und darf höchstens 100 Jahre dauern.'
		);
	}
	if (
		principal &&
		payment &&
		annualRate !== null &&
		payment < monthlyInterest(principal, annualRate)
	) {
		fields.fail('payment', 'Die Rate muss mindestens die monatlichen Zinsen decken.');
	}
	if (disbursementDate && settledDate && settledDate < disbursementDate) {
		fields.fail('settledDate', 'Das Ablösedatum darf nicht vor der Auszahlung liegen.');
	}
	return fields.resultWithValues(() => ({
		bank,
		principal: principal!,
		payment: payment!,
		annualRate: annualRate!,
		disbursementDate: disbursementDate!,
		fixedUntilDate: fixedUntilDate!,
		leadMonths: leadMonths!,
		replacesLoanId,
		settledDate
	}));
}
