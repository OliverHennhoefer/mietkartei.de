; A late first approval can still claim the outstanding prepayments.
(declare-const claim Int)
(declare-const charge Int)
(push 1)
(assert (and late residential (not justified) (= previous 0)))
(assert (and (> balance unpaid) (> unpaid 0) (= charge 0) (valid claim charge)))
(check-sat) ; example: sat
(pop 1)

; Construct the claim by capping the total at previous + unpaid. Would the
; corresponding new ledger entry ever violate the contract?
(define-fun limit () Int (+ previous unpaid))
(define-fun candidate () Int (ite (and capped (> balance limit)) limit balance))
(push 1)
(assert (not (valid candidate (- candidate unpaid))))
(check-sat) ; existence: unsat
(pop 1)

; Can two different claims or charges be valid for the same inputs?
(declare-const claim2 Int)
(declare-const charge2 Int)
(push 1)
(assert (and (valid claim charge) (valid claim2 charge2)))
(assert (or (distinct claim claim2) (distinct charge charge2)))
(check-sat) ; uniqueness: unsat
(pop 1)

; Negative control. Booking the full claim again counts arrears twice.
(push 1)
(assert (and (not capped) (> unpaid 0) (valid claim charge)))
(assert (not (valid claim claim)))
(check-sat) ; double charge: sat
(pop 1)
