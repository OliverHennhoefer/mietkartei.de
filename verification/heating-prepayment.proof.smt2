; 636 euros for January through April imply 100 euros per month.
(push 1)
(assert (and (= consumption 63600) (= timed 0) (= change 0)
             (= days 120) (= yearDays 365) (= share 530) (valid 10000)))
(check-sat)
(pop 1)

; The rounded amount or the missing-estimate marker always satisfies the contract.
(push 1)
(assert (not (valid (ite enough (div (+ annual 6) 12) (- 1)))))
(check-sat)
(pop 1)

; Two distinct suggestions for one lease cannot both be valid.
(declare-const one Int)
(declare-const two Int)
(push 1)
(assert (and (valid one) (valid two) (distinct one two)))
(check-sat)
(pop 1)

; Negative control. Scaling winter heating by calendar days can give the wrong amount.
(push 1)
(assert (and (= consumption 63600) (= timed 0) (= change 0)
             (= days 120) (= yearDays 365) (= share 530)
             (not (valid (nearest (* consumption yearDays) (* days 12))))))
(check-sat)
(pop 1)
