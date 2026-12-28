; Settlement contract. All monetary values are mathematical integers in cents.
; The signed deposit balance, total deductions and arrears are supplied by the caller.
(set-logic QF_LIA)
(declare-const held Int)
(declare-const interest Int)
(declare-const deducted Int)
(declare-const arrears Int)
(declare-const useOffset Bool)
(assert (and (>= interest 0) (>= deducted 0)))

(define-fun funds () Int (+ held interest))
(define-fun debt () Int (ite (> arrears 0) arrears 0))
(define-fun accepted () Bool (and (> funds 0) (<= deducted funds)))

; State what a valid result means, independently of the algorithm.
(define-fun valid ((offset Int) (payout Int) (remaining Int)) Bool
  (and accepted
       (>= offset 0) (>= payout 0) (>= remaining 0)
       (= (+ deducted offset payout) funds)
       (= (+ offset remaining) debt)
       (ite useOffset (or (= payout 0) (= remaining 0)) (= offset 0))))
