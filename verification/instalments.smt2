; Designated rent, already capped at the month's charge. All values in cents.
(set-logic QF_LIA)
(declare-const charge Int)
(declare-const amount Int)
(declare-const before Int)
(declare-const designated Int)
(assert (and (>= amount 2) (<= amount charge)
             (<= 0 before (- charge amount)) (<= 0 designated charge)))

; Each cent belongs either to the previously covered share or to a rate.
; The original designation takes priority, then the rates, then any excess.
(define-fun valid ((prior Int) (scheduled Int)) Bool
  (and (<= 0 prior (- charge amount)) (<= 0 scheduled amount)
       (= (+ prior scheduled) designated)
       (or (>= prior before) (= scheduled 0))
       (or (<= prior before) (= scheduled amount))))
