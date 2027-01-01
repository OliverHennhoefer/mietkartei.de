; A 120-euro credit plus 1,800 euros of advances.
(push 1)
(assert (and (= costs (- 12000)) (= advances 180000) (valid (- 192000) 0)))
(check-sat)
(pop 1)

; Rounding up to whole euros and clamping only the proposal always works.
(push 1)
(assert (not (valid (- costs advances) (ite (<= costs 0) 0 (* 100 (div (+ costs 1199) 1200))))))
(check-sat)
(pop 1)

; A given settlement has only one balance and one proposal.
(declare-const b1 Int)
(declare-const b2 Int)
(declare-const m1 Int)
(declare-const m2 Int)
(push 1)
(assert (and (valid b1 m1) (valid b2 m2) (or (distinct b1 b2) (distinct m1 m2))))
(check-sat)
(pop 1)

; Negative control. Rounding a credit without a floor can yield a negative advance.
(push 1)
(assert (and (= costs (- 12000))
             (not (valid (- costs advances) (* 100 (div (+ costs 1199) 1200))))))
(check-sat)
(pop 1)
