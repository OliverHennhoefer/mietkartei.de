; A feasible case with some debt and some cash paid back.
(declare-const offset Int)
(declare-const payout Int)
(declare-const remaining Int)
(push 1)
(assert (and (valid offset payout remaining) (> offset 0) (> payout 0)))
(check-sat) ; example: sat
(pop 1)

; Construct a witness. Could any accepted input lack this valid result?
(define-fun free () Int (- funds deducted))
(define-fun candidate () Int (ite useOffset (ite (< debt free) debt free) 0))
(push 1)
(assert accepted)
(assert (not (valid candidate (- free candidate) (- debt candidate))))
(check-sat) ; existence: unsat
(pop 1)

; Can two distinct results satisfy the contract for the same input?
(declare-const offset2 Int)
(declare-const payout2 Int)
(declare-const remaining2 Int)
(push 1)
(assert (and (valid offset payout remaining) (valid offset2 payout2 remaining2)))
(assert (or (distinct offset offset2)
            (distinct payout payout2)
            (distinct remaining remaining2)))
(check-sat) ; uniqueness: unsat
(pop 1)

; Negative control. With the "use the full available offset" condition dropped,
; the two balances can both be positive even when repayment is authorized.
(push 1)
(assert (and accepted useOffset (>= offset 0) (> payout 0) (> remaining 0)))
(assert (and (= (+ deducted offset payout) funds) (= (+ offset remaining) debt)))
(assert (not (valid offset payout remaining)))
(check-sat) ; weakened-contract: sat
(pop 1)
