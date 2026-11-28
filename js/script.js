document.addEventListener("DOMContentLoaded", () => {
    
    // ==========================================
    // 1. LOAD DYNAMIC PRODUCT DATA
    // ==========================================
    const urlParams = new URLSearchParams(window.location.search);
    const productId = urlParams.get('id') || 'yam'; // Defaults to yam
    const product = productData[productId];

    // If we are on the product page and found the product data
    if (product) {
        document.getElementById('product-breadcrumb').textContent = product.title;
        document.getElementById('product-title').textContent = product.title;
        document.getElementById('product-parish').textContent = product.parish;
        document.getElementById('product-price').textContent = product.price.toLocaleString('en-JM');
        document.getElementById('product-unit').textContent = product.unit;
        document.getElementById('product-desc').textContent = product.description;
        document.getElementById('product-stock').textContent = product.stock;
        document.getElementById('stock-unit').textContent = product.unit;
        document.getElementById('stock-unit-2').textContent = product.unit;
        document.getElementById('qty-unit').textContent = product.unit;
        document.getElementById('main-product-img').src = product.image;
        document.title = `${product.title} | Agri Connect`;
        document.getElementById('product-category').textContent = product.category;
        document.getElementById('harvest-date-text').textContent = product.harvestDate;
        document.getElementById('harvest-location-text').textContent = product.harvestLoc;
        document.getElementById('farmer-farm-name').textContent = product.farmerFarm;
        document.getElementById('farmer-name').textContent = product.farmerName;
        document.getElementById('farmer-initials').textContent = product.farmerInitials;
        document.getElementById('from-the-farm-desc').textContent = product.farmDesc;
        
        // Update thumbnails
        document.getElementById('thumb-1').src = product.image;
        document.getElementById('thumb-2').src = product.image;

        // Update Table
        document.getElementById('td-detail-1').textContent = product.detail1;
        document.getElementById('td-detail-2').textContent = product.detail2;
        document.getElementById('td-detail-3').textContent = product.detail3;
        document.getElementById('td-detail-4').textContent = product.detail4;
        
        // Dynamic Table Headers (changes based on Crops vs Livestock)
        if (product.unit === 'head') {
            document.getElementById('th-detail-1').textContent = "BREED";
            document.getElementById('th-detail-2').textContent = "AGE";
            document.getElementById('th-detail-3').textContent = "WEIGHT";
            document.getElementById('th-detail-4').textContent = "HEALTH";
        }
        // ---------------------------
        const tabReviews = document.getElementById('tab-reviews');
    }

    // ==========================================
    // 2. QUANTITY & CART LOGIC
    // ==========================================
    const btnMinus = document.getElementById('btn-minus');
    const btnPlus = document.getElementById('btn-plus');
    const qtyInput = document.getElementById('qty-input');
    const itemTotalText = document.querySelector('.item-total');
    const cartBtnText = document.getElementById('cart-btn-text');
    
    const errorMax = document.getElementById('qty-error-max'); 
    const errorMin = document.getElementById('qty-error-min'); 
    
    // Only run this logic if the elements exist on the page
    if (btnMinus && btnPlus && qtyInput) {
        
        // Pull values from the loaded product data, or default to yam
        const pricePerItem = product ? product.price : 250;
        const maxQty = product ? product.stock : 120;
        // If it's livestock (sold by "head"), min is 1. Otherwise, min is 5.
        const minQty = product && (product.unit === 'head' || product.unit === 'bird') ? 1 : 5;

        // Set the default value in the input box based on the min
        qtyInput.value = minQty;
        qtyInput.min = minQty;
        qtyInput.max = maxQty;

        function updateTotal() {
            let qty = parseInt(qtyInput.value) || minQty;
            
            errorMax.style.display = 'none';
            errorMin.style.display = 'none';

            if (qty < minQty) {
                qty = minQty;
                qtyInput.value = minQty;
                errorMin.style.display = 'block'; 
            } 
            else if (qty > maxQty) {
                qty = maxQty; 
                qtyInput.value = maxQty;
                errorMax.style.display = 'block'; 
            } 

            let total = qty * pricePerItem;
            let formattedTotal = total.toLocaleString('en-JM');

            itemTotalText.textContent = `Item total: J$${formattedTotal}`;
            cartBtnText.textContent = `Add to cart · J$${formattedTotal}`;
        }

        updateTotal();

        btnMinus.addEventListener('click', () => {
            let currentValue = parseInt(qtyInput.value) || minQty;
            if (currentValue > minQty) {
                qtyInput.value = currentValue - 1;
                updateTotal(); 
            } else {
                errorMin.style.display = 'block';
            }
        });

        btnPlus.addEventListener('click', () => {
            let currentValue = parseInt(qtyInput.value) || minQty;
            if (currentValue < maxQty) { 
                qtyInput.value = currentValue + 1;
                updateTotal(); 
            } else {
                errorMax.style.display = 'block';
            }
        });

        qtyInput.addEventListener('change', () => {
            updateTotal();
        });
    }

    // ==========================================
    // 3. TAB SWITCHING LOGIC
    // ==========================================
    const tabInfo = document.querySelector('.tab-headers a:nth-child(1)');
    const tabDelivery = document.querySelector('.tab-headers a:nth-child(2)');
    const tabReviews = document.getElementById('tab-reviews');

    const contentInfo = document.getElementById('product-info-content');
    const contentReviews = document.getElementById('reviews-content');

    if (tabInfo && tabReviews) {
        // Click "Product Information"
        tabInfo.addEventListener('click', (e) => {
            e.preventDefault();
            tabInfo.classList.add('active');
            tabReviews.classList.remove('active');
            
            contentInfo.style.display = 'flex'; // It's a flexbox
            contentReviews.style.display = 'none';
        });

        // Click "Reviews"
        tabReviews.addEventListener('click', (e) => {
            e.preventDefault();
            tabReviews.classList.add('active');
            tabInfo.classList.remove('active');
            
            contentInfo.style.display = 'none';
            contentReviews.style.display = 'grid'; // It's a CSS grid
        });
    }

        // ==========================================
    // 4. WRITE A REVIEW MODAL LOGIC
    // ==========================================
    const openModalBtn = document.getElementById('open-review-btn');
    const closeModalBtn = document.getElementById('close-review-btn');
    const reviewModal = document.getElementById('review-modal');

    if (openModalBtn && reviewModal) {
        // Open Modal
        openModalBtn.addEventListener('click', () => {
            reviewModal.style.display = 'flex';
        });

        // Close Modal on X click
        closeModalBtn.addEventListener('click', () => {
            reviewModal.style.display = 'none';
        });

        // Close Modal when clicking outside the box
        window.addEventListener('click', (e) => {
            if (e.target === reviewModal) {
                reviewModal.style.display = 'none';
            }
        });

    }


        // ==========================================
    // 5. DYNAMIC REVIEWS & LOCALSTORAGE LOGIC
    // ==========================================
    
    // Grab the product ID from the URL (or default to yam)
    const reviewUrlParams = new URLSearchParams(window.location.search);
    const reviewProductId = reviewUrlParams.get('id') || 'yam';

    // Retrieve user-submitted reviews from LocalStorage (or an empty array if none)
    let userReviews = JSON.parse(localStorage.getItem('agri_reviews')) || {};
    
    // Combine default dummy reviews with user-submitted ones
    const defaultReviews = product ? (product.reviews || []) : [];
    const currentProductUserReviews = userReviews[reviewProductId] || [];
    const allReviews = [...currentProductUserReviews, ...defaultReviews]; // User reviews show first

    // Function to render the review section
    function renderReviews() {
        const reviewListContainer = document.getElementById('review-list-container');
        const tabCount = document.getElementById('tab-review-count');
        const totalCount = document.getElementById('total-review-count');
        
        if (!reviewListContainer) return;

        // Update counts everywhere
        if (tabCount) tabCount.textContent = allReviews.length;
        if (totalCount) totalCount.textContent = allReviews.length;
        document.querySelector('.reviews').innerHTML = `★ 4.9 (${allReviews.length} reviews) · <span id="product-parish">${product.parish}</span>, Jamaica`;

        // Clear current list
        reviewListContainer.innerHTML = '';

        // Math for rating summary
        let starCounts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
        let totalRating = 0;

        allReviews.forEach(review => {
            starCounts[review.rating]++;
            totalRating += review.rating;

            // Generate HTML for the review card
            const starHTML = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
            
            const card = document.createElement('div');
            card.className = 'review-card';
            card.innerHTML = `
                <div class="review-header">
                    <div class="reviewer-info">
                        <div class="avatar-small" style="background:#E8F0EA; color:var(--dark-spruce);">${review.initials}</div>
                        <div>
                            <h4>${review.name}</h4>
                            <p class="review-date">${review.date}</p>
                        </div>
                    </div>
                    <div class="stars small" style="color: var(--olive);">${starHTML}</div>
                </div>
                <p class="review-text">${review.text}</p>
            `;
            reviewListContainer.appendChild(card);
        });

        // Calculate Average
        if (allReviews.length > 0) {
            const avg = (totalRating / allReviews.length).toFixed(1);
            document.getElementById('avg-rating').textContent = avg;
            
            // Update summary bars
            [5, 4, 3, 2, 1].forEach(star => {
                document.getElementById(`count-${star}`).textContent = starCounts[star];
                const percentage = (starCounts[star] / allReviews.length) * 100;
                document.getElementById(`bar-${star}`).style.width = `${percentage}%`;
            });
        } else {
            document.getElementById('avg-rating').textContent = "0.0";
            document.getElementById('review-list-container').innerHTML = "<p style='color:#666;'>No reviews yet. Be the first to write one!</p>";
        }
    }

    // Call it on load
    if (document.getElementById('review-list-container')) {
        renderReviews();
    }

    // Handle Submitting a New Review
    const reviewForm = document.getElementById('review-form');
    
    if (reviewForm) {
        reviewForm.addEventListener('submit', (e) => {
            e.preventDefault();
            
            // Get form data
            const ratingInput = document.querySelector('input[name="star-radio"]:checked');
            const textInput = document.querySelector('.review-modal-content textarea').value;
            
            if (!ratingInput) {
                alert("Please select a star rating before submitting.");
                return;
            }

            // Create new review object
            const newReview = {
                name: "You (Verified Buyer)",
                initials: "ME",
                date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
                rating: parseInt(ratingInput.value),
                text: textInput
            };

            // Update LocalStorage
            if (!userReviews[reviewProductId]) {
                userReviews[reviewProductId] = [];
            }
            userReviews[reviewProductId].unshift(newReview); // Add to the beginning
            
            localStorage.setItem('agri_reviews', JSON.stringify(userReviews));

            // Update UI
            allReviews.unshift(newReview); // Add to current memory
            renderReviews(); // Re-draw the list

            // Close and reset
            document.getElementById('review-modal').style.display = 'none';
            reviewForm.reset();
        });
    }

    
});