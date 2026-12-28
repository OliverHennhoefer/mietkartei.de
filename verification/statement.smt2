; Approval of one lease statement. All amounts are mathematical integers in cents.
; balance = allocated costs less paid prepayments. unpaid is already on the ledger.
; previous is the net posting of the latest version delivered in time, or zero if none.
(set-logic QF_LIA)
(declare-const balance Int)
(declare-const unpaid Int)
(declare-const previous Int)
(declare-const late Bool)
(declare-const residential Bool)
(declare-const justified Bool)
(assert (>= unpaid 0))

(define-fun capped () Bool (and late residential (not justified)))

; The claim includes existing arrears exactly once. It must reach the balance or,
; if the deadline prevents this, the largest permitted additional posting.
(define-fun valid ((claim Int) (charge Int)) Bool
  (and (= (+ unpaid charge) claim)
       (<= claim balance)
       (ite capped
            (and (<= charge previous) (or (= claim balance) (= charge previous)))
            (= claim balance))))
