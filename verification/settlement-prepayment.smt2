; A settlement with known annual costs (possibly a net credit). All amounts in cents.
(set-logic QF_LIA)
(declare-const costs Int)
(declare-const advances Int)
(assert (>= advances 0))

; The signed balance keeps the entire credit. The proposal is the smallest non-negative
; whole-euro amount whose twelve payments cover the costs.
(define-fun valid ((balance Int) (monthly Int)) Bool
  (and (= balance (- costs advances))
       (>= monthly 0) (= (mod monthly 100) 0)
       (>= (* 12 monthly) costs)
       (or (= monthly 0) (< (* 12 (- monthly 100)) costs))))
